import { build } from 'esbuild';
import assert from 'node:assert/strict';
import test from 'node:test';

// Pure synthetic upstream and D1 doubles. Keep the Worker entirely in memory
// so these tests do not race the existing Worker adapter build.
const source = (
  await build({ entryPoints: ['worker/index.ts'], bundle: true, format: 'esm', platform: 'browser', write: false })
).outputFiles[0].contents;
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
let sequence = 0;
const host = 7100,
  paid = 7101,
  sibling = 7102,
  free = 7103,
  independent = 7104,
  nonGame = 7105;
const sku = (id) => ({
  packageid: 20000 + id,
  purchase_option_name: 'Title ' + id,
  final_price_in_cents: '1499',
  formatted_final_price: '¥14.99',
});
const membership = (id) => ({ id: 20000 + id, item_type: 1, success: 1, included_appids: [id] });
function app(id, type, parent, compatible = []) {
  return {
    id,
    appid: id,
    type,
    visible: true,
    name: 'Title ' + id,
    success: 1,
    item_type: 0,
    related_items: { parent_appid: parent, dlc_parent_appids: compatible },
    purchase_options: [sku(id)],
    included_items: { included_packages: [membership(id)] },
  };
}

async function fixture(t, { count = 16, standalone = false, bridge = false } = {}) {
  const worker = (await import(moduleUrl + '#' + ++sequence)).default;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const products = new Map();
  const children = Array.from({ length: count }, (_, i) => 7200 + i);
  const base = app(host, 0);
  if (!standalone) {
    base.purchase_notes = [{ text_bbcode: '[url=https://store.steampowered.com/app/' + free + '/]Play[/url]' }];
    base.purchase_options = [sku(paid), sku(sibling)];
    const one = app(paid, 0, host);
    one.purchase_options.push({ ...sku(8000), package_group: 'currency' });
    const two = app(sibling, 0, host);
    base.included_items = {
      included_apps: [one, two],
      included_packages: [membership(paid), membership(sibling)],
    };
    const trial = { ...app(free, 0, host), is_free: true, purchase_options: [] };
    for (const work of [one, two, trial, app(independent, 0), app(nonGame, 14, host), app(8100, 4, independent)])
      products.set(work.id, work);
  }
  products.set(host, base);
  for (const id of children)
    products.set(id, app(id, 4, host, standalone ? [] : [paid, free, independent, nonGame]));
  const fault = {};
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (target) => {
    const u = new URL(target);
    requests.push(u.pathname);
    const down = () => new Response('', { status: 503 });
    if (u.pathname === '/api/appdetails') {
      const id = Number(u.searchParams.get('appids'));
      if (fault.details === id) return down();
      const dlc = id === host ? children : id === independent ? [8100] : [];
      return Response.json({
        [id]: { success: true, data: { steam_appid: id, name: 'Title ' + id, type: 'game', dlc } },
      });
    }
    if (!['/api/storeitems', '/api/browse', '/IStoreBrowseService/GetItems/v1/'].includes(u.pathname))
      return down();
    const ids = bridge
      ? (u.searchParams.get('ids') ?? u.searchParams.get('appid')).split(',').map(Number)
      : JSON.parse(u.searchParams.get('input_json')).ids.map((item) => item.appid);
    if (ids.includes(fault.batch)) return down();
    if (ids.includes(fault.limited)) return new Response('', { status: 429, headers: { 'Retry-After': '90' } });
    const store_items = ids.filter((id) => id !== fault.omit).map((id) => products.get(id));
    return Response.json({ response: { store_items } });
  });
  const cache = new Map();
  const db = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) {
          values = args;
          return this;
        },
        async first() {
          return sql.includes('FROM game_cache') ? cache.get(values[0]) : null;
        },
        async run() {
          if (sql.includes('INTO game_cache'))
            cache.set(values[0], { status: values[5], payload_json: values[6], expires_at: values[8] });
          return { meta: { changes: 0 } };
        },
      };
    },
  };
  const env = {
    LIVE_STORE_ENABLED: 'true',
    PREVIEW_MODE: 'true',
    DB: db,
    ...(bridge ? { LOCAL_STEAM_BRIDGE: 'http://127.0.0.1:8789' } : {}),
  };
  const get = async (id = host, query = '?region=CN') => {
    const pending = [];
    const res = await worker.fetch(new Request('https://sample.invalid/api/games/' + id + query), env, {
      waitUntil: (p) => pending.push(p),
    });
    const body = await res.json();
    await Promise.all(pending);
    assert.equal(res.status, 200);
    return { ...body, policy: res.headers.get('cache-control') };
  };
  return { get, requests, fault, products, advance: (n) => (now += n) };
}

const title = (result, id) => result.game.storeScope.titles.find((g) => g.appId === id);
function partial(result) {
  assert.equal(result.policy, 'no-store');
  assert.equal(result.game.dataTrust, 'partial');
  assert(result.game.storeScope.retryAt > Date.now());
  assert(result.payload.expiresAt <= Date.now() + 60000);
}

test('a failed launcher batch never becomes a complete child or a long-lived direct lookup', async (t) => {
  const { get, fault, advance } = await fixture(t);
  fault.batch = 7200;
  const hub = await get();
  partial(hub);
  assert.equal(title(hub, free).storeScope.verifiedIds.length, 6);
  assert.equal(title(hub, free).dataTrust, 'partial');
  assert(title(hub, free).storeScope.retryAt);
  assert.equal(title(hub, paid).offers[0].prices.CN.priceMinor, 1499);
  const child = await get(paid);
  partial(child);
  assert.equal(child.payload.expiresAt, hub.payload.expiresAt);
  const again = await get(paid);
  assert.equal(again.payload.cache, 'hit');
  partial(again);
  delete fault.batch;
  advance(61000);
  const recovered = await get(paid);
  assert.equal(recovered.game.storeScope.verifiedIds.length, 16);
  assert(!recovered.game.storeScope.retryAt);
});

test('missing launcher appdetails is different from a verified empty DLC list', async (t) => {
  const { get, fault, advance } = await fixture(t);
  fault.details = host;
  const result = await get();
  partial(result);
  assert.equal(title(result, paid).dataTrust, 'partial');
  assert(title(result, paid).storeScope.retryAt);
  delete fault.details;
  advance(61000);
  const complete = await get();
  assert.equal(complete.game.storeScope.verifiedIds.length, 16);
  assert.equal(complete.game.storeScope.titles.length, 4);
  assert(!complete.game.storeScope.retryAt, 'non-game rows are legitimate exclusions');
});

test('omitted related titles trigger recovery, including the free title in a purchase note', async (t) => {
  const { get, fault, advance } = await fixture(t, { bridge: true });
  fault.omit = free;
  const result = await get();
  assert(!title(result, free));
  partial(result);
  delete fault.omit;
  advance(61000);
  const recovered = await get();
  assert.equal(title(recovered, free).offers[0].prices.CN.priceMinor, 0);
  assert(!recovered.game.storeScope.retryAt);
});

for (const field of ['details', 'omit']) {
  test('independent work ' + field + ' failure marks the affected title and the parent', async (t) => {
    const { get, fault, advance } = await fixture(t);
    fault[field] = field === 'details' ? independent : 8100;
    const hub = await get();
    partial(hub);
    const game = title(hub, independent);
    assert.equal(game.dataTrust, 'partial');
    assert(game.storeScope.retryAt);
    assert.equal(game.storeScope.verifiedIds.length, 16);
    delete fault[field];
    advance(61000);
    const after = await get();
    assert.equal(title(after, independent).storeScope.verifiedIds.length, 17);
    assert(!after.game.storeScope.retryAt);
  });
}

test('the deterministic 160-item budget does not trigger a repeat of the same batches every minute', async (t) => {
  const { get, requests, advance } = await fixture(t, { standalone: true, count: 169 });
  const result = await get();
  assert.equal(result.game.storeScope.listedIds.length, 169);
  assert.equal(result.game.storeScope.verifiedIds.length, 160);
  assert.equal(result.game.storeScope.excluded.length, 9);
  assert.equal(result.game.dataTrust, 'partial');
  assert(!result.game.storeScope.retryAt);
  assert.match(result.game.incompleteReason, /上限/);
  assert.doesNotMatch(result.game.incompleteReason, /重试/);
  const n = requests.length;
  assert(n <= 18);
  advance(61000);
  assert.equal((await get()).payload.cache, 'hit');
  assert.equal(requests.length, n);
});

test('D1 hit never gives a fresh minute of HTTP caching beyond its remaining lifetime', async (t) => {
  const { get, advance } = await fixture(t);
  const first = await get();
  advance(first.payload.expiresAt - Date.now() - 2500);
  const again = await get();
  assert.equal(again.payload.cache, 'hit');
  assert(again.policy === 'no-store' || Number(again.policy.match(/max-age=(\d+)/)?.[1]) <= 2);
});

test('equivalent market spellings and unrelated query flags share one in-flight lookup', async (t) => {
  const { get, requests } = await fixture(t, { standalone: true });
  const [a, b] = await Promise.all([get(), get(host, '?region=cn&x=2')]);
  assert.deepEqual(a.game, b.game);
  assert.equal(requests.length, 4);
});

test('a StoreBrowse cooldown keeps verified launcher packages without inventing titles or losing the backoff', async (t) => {
  const { get, fault, requests, advance } = await fixture(t);
  fault.limited = 7200;
  const result = await get();
  const first = title(result, paid);
  assert(first, 'the main listing explicitly sold this child');
  assert.equal(first.offers[0].prices.CN.priceMinor, 1499);
  assert.deepEqual(
    first.offers[0].grants.map((i) => i.entitlementId),
    ['app/' + paid],
  );
  assert(!first.offers.some((x) => x.editionTier === 'upgrade'));
  assert(!title(result, free), 'a linked note does not prove a free license');
  assert(!title(result, independent));
  assert.equal(first.dataTrust, 'partial');
  assert.equal(result.policy, 'no-store');
  assert.equal(first.storeScope.retryAt, Date.now() + 90_000);
  const previous = requests.length;
  delete fault.limited;
  advance(61_000);
  const held = await get();
  assert.equal(held.payload.cache, 'hit');
  assert.equal(requests.length, previous);
  advance(30_000);
  const fresh = await get();
  assert.equal(fresh.game.storeScope.titles.length, 4);
  assert(!fresh.game.storeScope.retryAt);
});

test('a missing individual work is also incomplete when every DLC request succeeded', async (t) => {
  const { get, fault } = await fixture(t);
  fault.omit = paid;
  const result = await get();
  partial(result);
  assert.equal(title(result, paid)?.dataTrust, 'partial');
  assert.equal(title(result, paid)?.offers[0].prices.CN.priceMinor, 1499);
  assert(title(result, paid).storeScope.retryAt);
  assert(!title(result, sibling).storeScope.retryAt);
});

test('fallback uses only current same-market single-game sales and never borrows modes from the launcher', async (t) => {
  const { get, fault, products } = await fixture(t);
  fault.omit = paid;
  const main = products.get(host);
  main.full_description_bbcode = 'Single-player campaign / multiplayer / zombies';
  for (const [n, label, options, grants] of [
    [1, 'A subscription', { recurrence_info: {} }, [paid]],
    [2, 'Other market', { formatted_final_price: '$14.99' }, [paid]],
    [3, 'Cross-title', {}, [paid, sibling]],
    [4, 'Old promotion', { active_discounts: [{ discount_end_date: 1 }] }, [paid]],
    [5, 'Title ' + paid + ' upgrade pack', {}, [paid]],
    [6, 'Partial chapter 1', {}, [paid]],
    [7, 'Game currency', { package_group: 'points' }, [paid]],
    [8, 'Blocked', { user_can_purchase: false }, [paid]],
  ]) {
    const id = 8300 + n;
    main.purchase_options.push({ ...sku(id), purchase_option_name: label, ...options });
    main.included_items.included_packages.push({ ...membership(id), included_appids: grants });
  }
  const result = await get();
  const work = title(result, paid);
  assert(work);
  assert.deepEqual(work.storeScope.modes, []);
  assert.deepEqual(
    work.offers.filter((o) => o.grants.some((g) => g.entitlementId === 'app/' + paid)).map((o) => o.id),
    ['sub/' + (20000 + paid)],
  );
  assert(!work.entitlements.some((e) => e.appId === sibling));
  assert(!work.storeScope.otherOffers.some((o) => o.group === 'currency'));
  assert.equal(
    work.offers[0].prices.CN.sourceUrl,
    'https://store.steampowered.com/app/' + host + '/?cc=cn&l=schinese',
  );
});

test('no fallback on explicit non-game or when no valid sale remains for a missing child', async (t) => {
  const { get, fault, products } = await fixture(t);
  fault.omit = paid;
  products.get(host).purchase_options[0].formatted_final_price = '$14.99';
  products.set(sibling, { ...products.get(sibling), type: 14 });
  const result = await get();
  partial(result);
  assert(!title(result, paid));
  assert(!title(result, sibling));
});

test('a mention conflicting with structured compatibility produces a priced notice and never a new grant', async (t) => {
  const { get, products } = await fixture(t);
  const child = products.get(7200);
  child.basic_info = { short_description: 'This pack features content for Title ' + sibling + '.' };
  const hub = await get();
  const game = title(hub, sibling);
  assert.equal(game.dataTrust, 'partial');
  assert(!game.storeScope.retryAt);
  assert(!game.entitlements.some((e) => e.appId === child.id));
  assert(!game.offers.some((o) => o.steamId === 20000 + child.id));
  const notice = game.storeScope.otherOffers.find((o) => o.originId === child.id);
  assert.equal(notice.group, 'unverified');
  assert.equal(notice.priceMinor, 1499);
  assert.equal(notice.url, 'https://store.steampowered.com/sub/' + (20000 + child.id) + '/?cc=cn&l=schinese');
});
