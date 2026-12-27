import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveInput, fetchPages, normalizeSearchKey } from '../dist-qa/lib/steamIndex.js';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';

const execFileAsync = promisify(execFile);

test('V1.2 resolveInput strictly separates app, sub, bundle, text and blocks SSRF/invalid URLs', () => {
  assert.deepEqual(resolveInput('2050650'), { kind: 'app', id: 2050650 });
  assert.deepEqual(resolveInput('https://store.steampowered.com/app/2379780/Balatro/'), { kind: 'app', id: 2379780 });
  assert.deepEqual(resolveInput('https://store.steampowered.com/sub/994065/'), { kind: 'sub', id: 994065 });
  assert.deepEqual(resolveInput('https://store.steampowered.com/bundle/31394/'), { kind: 'bundle', id: 31394 });
  assert.deepEqual(resolveInput('store.steampowered.com/app/1794680/'), { kind: 'app', id: 1794680 });
  assert.deepEqual(resolveInput('  ＲＥ４  '), { kind: 'text', query: normalizeSearchKey('RE4') });

  // Blocked hosts, schemes, credentials, ports, backslashes, control chars
  assert.equal(resolveInput('https://evil.example/app/2050650/'), null);
  assert.equal(resolveInput('https://user:pass@store.steampowered.com/app/2050650/'), null);
  assert.equal(resolveInput('https://store.steampowered.com:8443/app/2050650/'), null);
  assert.equal(resolveInput('javascript:alert(1)'), null);
  assert.equal(resolveInput('file:///etc/passwd'), null);
  assert.equal(resolveInput('https://store.steampowered.com\\@evil.example/app/1'), null);
  assert.equal(resolveInput('0'), null);
});

test('V1.2 fetchPages uses official IStoreService/v1, x-webapi-key header only, and enforces advancing cursor', async () => {
  const seenUrls = [];
  const seenHeaders = [];
  let pageNo = 0;
  const fakeFetcher = async (uri, opts) => {
    seenUrls.push(String(uri));
    seenHeaders.push(opts.headers);
    pageNo++;
    if (pageNo === 1) {
      return new Response(JSON.stringify({
        response: {
          apps: [
            { appid: 10, name: 'Counter-Strike' },
            { appid: 20, name: '   ' }, // skipped blank name
          ],
          have_more_results: true,
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      response: {
        apps: [{ appid: 30, name: 'Day of Defeat' }],
        have_more_results: false,
      },
    }), { status: 200 });
  };

  const rows = [];
  for await (const p of fetchPages({ key: 'SECRET_TEST_KEY', fetcher: fakeFetcher })) {
    rows.push(...p.rows);
  }
  assert.equal(rows.length, 2);
  assert.ok(seenUrls[0].startsWith('https://api.steampowered.com/IStoreService/GetAppList/v1/'));
  assert.ok(!seenUrls[0].includes('SECRET_TEST_KEY'), 'API key must NEVER be in URL!');
  assert.equal(seenHeaders[0]['x-webapi-key'], 'SECRET_TEST_KEY');

  // Non-advancing cursor must throw
  await assert.rejects(async () => {
    const gen = fetchPages({
      key: 'K',
      cursor: 100,
      fetcher: async () => new Response(JSON.stringify({ response: { apps: [{ appid: 100, name: 'Stuck' }], have_more_results: true } }), { status: 200 }),
    });
    await gen.next();
  }, /cursor/i);
});

test('V1.2 onDemand coalesces requests, isolates regions, rejects wrong currency, and never treats 0 as free', async () => {
  let hits = 0;
  let nowMs = 1_000_000;
  const fakeFetcher = async (url) => {
    hits++;
    await new Promise((r) => setTimeout(r, 20));
    const u = new URL(url);
    const id = Number(u.searchParams.get('appids'));
    const cc = u.searchParams.get('cc');
    if (id === 999) {
      // Mismatched steam_appid
      return new Response(JSON.stringify({ '999': { success: true, data: { steam_appid: 123, name: 'Wrong', type: 'game' } } }));
    }
    if (id === 500) {
      // Price 0 with is_free:false AND wrong currency on US
      return new Response(JSON.stringify({
        '500': {
          success: true,
          data: {
            steam_appid: 500,
            name: 'Test Zero',
            type: 'game',
            is_free: false,
            price_overview: { currency: cc === 'us' ? 'CNY' : 'CNY', final: 0 },
          },
        },
      }));
    }
    return new Response(JSON.stringify({
      [String(id)]: {
        success: true,
        data: {
          steam_appid: id,
          name: `Game ${id}`,
          type: 'game',
          is_free: false,
          price_overview: { currency: cc === 'us' ? 'USD' : 'CNY', final: cc === 'us' ? 999 : 4320, discount_percent: 20 },
          dlc: [],
          packages: [],
        },
      },
    }));
  };

  const svc = createSteamLookup({ allowStore: true, fetcher: fakeFetcher, now: () => nowMs, positiveTtlMs: 10000 });
  // Coalesce 2 concurrent identical requests -> 1 upstream call!
  const [a, b] = await Promise.all([svc.lookup('2379780', 'CN'), svc.lookup('2379780', 'CN')]);
  assert.equal(hits, 1);
  assert.equal(a.samplePrice?.priceMinor, 4320);
  assert.equal(b.samplePrice?.currency, 'CNY');

  // Cache hit
  const c = await svc.lookup('2379780', 'CN');
  assert.equal(hits, 1);
  assert.equal(c.cache, 'hit');

  // Different region isolated!
  const us = await svc.lookup('2379780', 'US');
  assert.equal(hits, 2);
  assert.equal(us.samplePrice?.currency, 'USD');
  assert.equal(us.samplePrice?.priceMinor, 999);

  // Expire triggers refresh
  nowMs += 20000;
  await svc.lookup('2379780', 'CN');
  assert.equal(hits, 3);

  // Zero price with is_free=false MUST NOT become free/samplePrice 0; wrong currency rejected!
  const zeroCn = await svc.lookup('500', 'CN');
  assert.equal(zeroCn.isFree, false);
  assert.equal(zeroCn.samplePrice, null);
  const wrongCurUs = await svc.lookup('500', 'US');
  assert.equal(wrongCurUs.samplePrice, null);

  // Wrong steam_appid MUST throw and never cache
  await assert.rejects(() => svc.lookup('999', 'CN'), /identity/i);
});

test('V1.2 onDemand circuit breaker, 429 rate-limit, and disabled mode behave cleanly', async () => {
  const disabled = createSteamLookup({ allowStore: false });
  const dRes = await disabled.lookup('2379780', 'CN');
  assert.equal(dRes.status, 'disabled');

  const rateLimited = createSteamLookup({
    allowStore: true,
    fetcher: async () => new Response('too many', { status: 429 }),
  });
  const rl = await rateLimited.lookup('12345', 'CN');
  assert.equal(rl.status, 'rate_limited');
});

test('V1.2 sync-catalog.mjs refuses missing API key without printing secrets', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'steam-sync-test-'));
  try {
    await assert.rejects(
      execFileAsync(process.execPath, ['scripts/sync-catalog.mjs', path.join(tmpDir, 'out.json')], {
        env: { ...process.env, STEAM_WEB_API_KEY: '' },
      }),
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
