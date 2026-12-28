import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
await build({
  entryPoints: ['worker/index.ts'],
  outfile: 'dist-qa/worker.mjs',
  format: 'esm',
  bundle: true,
  platform: 'browser',
});
const handler = (await import('../dist-qa/worker.mjs')).default;
const env = { LIVE_STORE_ENABLED: 'true', PREVIEW_MODE: 'true' };
const route = (path, vars = env) =>
  handler.fetch(new Request('https://steam.thewyj.uk' + path), vars, { waitUntil: () => {} });
const mock = (t, fn) => t.mock.method(globalThis, 'fetch', fn);
const base = (id) =>
  Response.json({
    [id]: { success: true, data: { type: 'game', steam_appid: id, name: 'World', dlc: [], packages: [] } },
  });
function db() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync('migrations/0001_v12_catalog.sql', 'utf8'));
  return {
    db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      let values = [];
      return {
        bind(...args) {
          values = args;
          return this;
        },
        all() {
          return { results: stmt.all(...values) };
        },
        async first() {
          return stmt.get(...values);
        },
        run() {
          return stmt.run(...values);
        },
      };
    },
    batch(list) {
      return list.map((x) => x.all());
    },
  };
}
test('outage not cached as a missing game, immediate retry recovers', async () => {
  let n = 0;
  const lookup = createSteamLookup({
    allowStore: true,
    fetcher: async () => (++n === 1 ? new Response('', { status: 502 }) : base(8)),
  });
  assert.equal((await lookup.lookup('8', 'CN')).status, 'upstream_error');
  assert.equal((await lookup.lookup('8', 'CN')).status, 'ok');
});
test('429 honors Retry-After across distinct app IDs and permits recovery', async () => {
  let n = 0,
    time = 1000;
  const lookup = createSteamLookup({
    allowStore: true,
    now: () => time,
    fetcher: async () =>
      ++n === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '40' } }) : base(70),
  });
  assert.equal((await lookup.lookup('70', 'CN')).status, 'rate_limited');
  time += 30000;
  await lookup.lookup('71', 'CN');
  assert.equal(n, 1);
  time += 11000;
  assert.equal((await lookup.lookup('70', 'CN')).status, 'ok');
});
test('unsupported region and invalid appid never silently route to CN', async (t) => {
  const stub = mock(t, async () => base(61));
  for (const path of [
    '/api/games/61?region=zz',
    '/api/games/0',
    '/api/games/4294967296',
    '/api/search?q=foo&region=zz',
  ]) {
    assert.equal((await route(path)).status, 400);
  }
  assert.equal(stub.mock.callCount(), 0);
});
test('regional not_found cannot turn a game shell into a global 404', async () => {
  const DB = db();
  DB.db.exec("INSERT INTO game_cache VALUES ('cn',61,'CN','schinese','v-old','not_found','{}',0,9999999999999)");
  const res = await route('/game/61/', {
    ...env,
    DB,
    ASSETS: {
      fetch: async (req) =>
        new URL(req.url).pathname === '/index.html'
          ? new Response('<div id="root">')
          : new Response('', { status: 404 }),
    },
  });
  assert.equal(res.status, 200);
});
test('untrusted D1 payload with wrong identity, market or currency is never served', async (t) => {
  const DB = db();
  const version = fs.readFileSync('worker/index.ts', 'utf8').match(/const DATA_VERSION = '([^']+)'/)[1];
  const key = 'US:schinese:555:' + version;
  DB.db
    .prepare('INSERT INTO game_cache VALUES (?,?,?,?,?,?,?,?,?)')
    .run(
      key,
      555,
      'US',
      'schinese',
      version,
      'ok',
      JSON.stringify({ status: 'ok', appid: 556, region: 'CN', currency: 'CNY' }),
      Date.now(),
      Date.now() + 5000,
    );
  mock(t, async (u) => (String(u).includes('/api/appdetails') ? base(555) : new Response('', { status: 503 })));
  const data = await (await route('/api/games/555?region=US', { ...env, DB })).json();
  assert.equal(data.payload.appid, 555);
  assert.equal(data.payload.currency, 'USD');
});
test('concurrent detail requests coalesce secondary official calls and use Browse if appdetails is down', async (t) => {
  let calls = 0;
  mock(t, async (u) => {
    if (!String(u).includes('/IStoreBrowseService/')) return new Response('', { status: 503 });
    calls++;
    return Response.json({
      response: {
        store_items: [
          {
            item_type: 0,
            id: 777,
            appid: 777,
            name: 'World',
            type: 0,
            visible: true,
            success: 1,
            purchase_options: [
              {
                packageid: 40,
                purchase_option_name: 'World',
                final_price_in_cents: '1990',
                formatted_final_price: '¥19.90',
              },
            ],
            included_items: { included_packages: [{ item_type: 1, id: 40, success: 1, included_appids: [777] }] },
          },
        ],
      },
    });
  });
  const results = await Promise.all([1, 2, 3].map(() => route('/api/games/777?region=CN').then((r) => r.json())));
  assert.equal(calls, 1);
  for (const r of results) {
    assert.equal(r.game.offers[0].prices.CN.priceMinor, 1990);
    assert.equal(r.game.dataTrust, 'partial');
  }
});
test('search outage returns explicit retry state and never persists a failure', async (t) => {
  const DB = db();
  mock(t, async () => new Response('', { status: 503 }));
  const res = await route('/api/search?q=zyxwvu', { ...env, DB });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal((await res.json()).liveFailed, true);
  assert.equal(DB.db.prepare('select count(*) n from search_cache').get().n, 0);
});

test('curated pages refresh the requested region without mixing old CN snapshots or replacing rights', async (t) => {
  mock(t, async (u) => {
    if (String(u).includes('IStoreBrowseService'))
      return Response.json({
        response: {
          store_items: [
            {
              item_type: 1,
              success: 1,
              visible: true,
              id: 367653,
              included_appids: [1091500],
              best_purchase_option: {
                packageid: 367653,
                final_price_in_cents: '200000',
                formatted_final_price: '¥ 2,000',
              },
            },
            {
              item_type: 1,
              success: 1,
              visible: true,
              id: 938169,
              included_appids: [2138330],
              best_purchase_option: {
                packageid: 938169,
                final_price_in_cents: '1990',
                formatted_final_price: '¥ 19.90',
              },
            },
          ],
        },
      });
    return new Response('', { status: 503 });
  });
  const result = await (await route('/api/games/1091500?region=JP')).json();
  const sub = result.game.offers.find((o) => o.id === 'sub/367653');
  assert.equal(sub.prices.JP?.priceMinor, 200000);
  assert.equal(sub.prices.JP?.currency, 'JPY');
  assert.deepEqual(
    sub.grants.map((g) => g.entitlementId),
    ['app/1091500'],
  );
  assert.equal(result.game.offers.find((o) => o.id === 'sub/938169').prices.JP?.priceMinor ?? null, null);
  assert.equal(result.game.dataTrust, 'partial');
});

test('partial cron failure never promotes a partial generation, and rate limits stop further Store calls', async (t) => {
  const DB = db();
  DB.db.exec("INSERT INTO catalog_meta VALUES ('active_price_version','healthy')");
  let calls = 0;
  mock(t, async (url) => {
    const key = new URL(url).searchParams.get('packageids');
    if (++calls === 1)
      return Response.json({ [key]: { success: true, data: { price: { currency: 'CNY', final: 100 } } } });
    return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
  });
  await handler.scheduled({}, { ...env, DB });
  assert.equal(
    DB.db.prepare("SELECT value FROM catalog_meta WHERE key='active_price_version'").get().value,
    'healthy',
  );
  assert.equal(calls, 2);
  assert.equal(DB.db.prepare('select status from price_refresh_log').get().status, 'partial');
});

test('search honors upstream Retry-After across different uncached queries', async (t) => {
  let count = 0;
  mock(t, async () => {
    count++;
    return new Response('', { status: 429, headers: { 'Retry-After': '50' } });
  });
  for (const q of ['nonexistent-example-a', 'nonexistent-example-b']) {
    const r = await route('/api/search?q=' + q);
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.equal((await r.json()).liveFailed, true);
  }
  assert.equal(count, 1);
});

test('direct bundle link exposes fixed versus personalized eligibility and rejects the wrong market', async (t) => {
  let currency = 'CNY';
  mock(t, async (u) =>
    Response.json({
      id: 222,
      title: 'Pair',
      officialPriceMinor: 930,
      officialCurrency: currency,
      bundleData: {
        m_bMustPurchaseAsSet: 1,
        m_rgItems: [
          {
            m_nPackageID: 11,
            m_rgIncludedAppIDs: [77, 88],
            m_nBasePriceInCents: 1200,
            m_nFinalPriceInCents: 1000,
            m_nFinalPriceWithBundleDiscount: 930,
          },
        ],
      },
    }),
  );
  const vars = { ...env, LOCAL_STEAM_BRIDGE: 'http://127.0.0.1:8789' };
  const a = await (await route('/api/bundle/222?region=CN', vars)).json();
  assert.equal(a.priceMinor, 930);
  assert.equal(a.offerKind, 'together');
  assert.match(a.message, /已拥有|未拥有/);
  currency = 'USD';
  const b = await (await route('/api/bundle/222?region=CN', vars)).json();
  assert.equal(b.priceMinor ?? null, null);
});

test('production HTML prevents edge script injection without weakening CSP or caching dynamic pages', async () => {
  const ASSETS = { fetch: async req => new URL(req.url).pathname.startsWith('/game/')
    ? new Response('', {status:404})
    : new Response('<div id="root"></div>', {headers:{'Content-Type':'text/html; charset=utf-8'}}) };
  for (const path of ['/', '/game/72/']) {
    const r = await route(path, {...env, ASSETS, PREVIEW_MODE:'false'});
    assert.match(r.headers.get('Content-Security-Policy'), /script-src 'self';/);
    assert.match(r.headers.get('Cache-Control'), /no-transform/);
    if (path!=='/') assert.match(r.headers.get('Cache-Control'), /no-store/);
  }
});
test('curated regional cache hit avoids unrelated snapshot reads and all Steam calls', async t => {
  const DB = db();
  const version=fs.readFileSync('worker/index.ts','utf8').match(/const DATA_VERSION = '([^']+)'/)[1];
  const game=JSON.parse(fs.readFileSync('src/data/games/1091500.json'));
  DB.db.prepare('INSERT INTO game_cache VALUES (?,?,?,?,?,?,?,?,?)')
    .run('CN:curated:1091500:'+version,1091500,'CN','schinese',version,'curated',JSON.stringify(game),Date.now(),Date.now()+8000);
  const count=t.mock.method(DB,'prepare');
  const upstream=mock(t,async()=>new Response('',{status:503}));
  const data=await (await route('/api/games/1091500?region=CN',{...env,DB})).json();
  assert.equal(data.cacheLayer,'d1');
  assert.equal(upstream.mock.callCount(),0);
  assert.equal(count.mock.callCount(),1);
});

test('punctuation after a two-word series stem survives a crowded first prefix without FTS',async()=>{
  const DB=db();
  DB.db.exec("INSERT INTO catalog_meta VALUES ('active_version','v')");
  const put=DB.db.prepare("INSERT INTO catalog_apps(version,appid,name,name_norm) VALUES('v',?,?,?)");
  for(let i=1;i<=40;i++)put.run(i,'Total Adventure '+i,'total adventure '+i);
  put.run(199,'Total War: WARHAMMER III','total war: warhammer iii');
  const json=await (await route('/api/search?q='+encodeURIComponent('全面战争 战锤3'),{...env,DB,LIVE_STORE_ENABLED:'false'})).json();
  assert.equal(json.results[0]?.appid,199);
});

test('public request lifetime survives a disconnect and stale producers cannot block the same URL', async (t) => {
  const clock = Date.now();
  let now=clock;
  t.mock.method(Date, 'now', ()=>now);
  const promises=[];
  const ctx={waitUntil: promise=>promises.push(promise)};
  const run=()=>handler.fetch(new Request('https://steam.thewyj.uk/api/games/412020?region=CN'),env,ctx);
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  let calls=0;
  mock(t, async u=>{
    if(String(u).includes('IStoreBrowseService') && ++calls===1)await blocked;
    return new Response('',{status:503});
  });
  const abandoned=run();
  await new Promise(resolve=>setImmediate(resolve));
  try{
    assert.ok(promises.length>=1,'register in-flight work with the Worker before the client can disconnect');
    now+=35000;
    const retry=run();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,2,'a stale request cannot hold the Metro CN cache key');
    assert.equal((await retry).status,200);
  }finally{
    release();await abandoned;await Promise.all(promises);
  }
});

test('compact search recovers short first words, punctuated initials, alternate exact spellings and an initial symbol', async () => {
  const DB = db();
  DB.db.exec("INSERT INTO catalog_meta VALUES ('active_version','v')");
  const insert = DB.db.prepare("INSERT INTO catalog_apps(version,appid,name,name_norm) VALUES('v',?,?,?)");
  const names = [
    'F.C. Mystery',
    '/Redshift',
    '《航行奇遇》',
    'I Can Read',
    'My Home Port',
    'SkyBall',
    'Sky Ball',
    'X-Flight 13',
    '人：世间',
  ];
  names.forEach((name, i) => insert.run(100 + i, name, name.normalize('NFKC').toLowerCase()));
  for (const [i, q] of [
    'fcmystery',
    'Redshift',
    '航行奇遇',
    'icanread',
    'myhomeport',
    'skyball',
    'skyball',
    'xflight13',
    '人世间',
  ].entries()) {
    const reply = await (
      await route('/api/search?q=' + encodeURIComponent(q), { ...env, DB, LIVE_STORE_ENABLED: 'false' })
    ).json();
    assert(!reply.localFailed);
    assert(
      reply.results.some((r) => r.appid === 100 + i),
      q,
    );
  }
});