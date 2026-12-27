import assert from 'node:assert/strict';
import { test } from 'node:test';
import { solveDetailed } from '../dist-qa/solver/solve.js';
import { buildRecommendation } from '../dist-qa/solver/recommend.js';

function makeLargeDlcGameOffers(dlcCount, bundlePrice, dlcPrice = 3800) {
  const offers = [
    { id: 'sub/base', items: ['base'], kind: 'fixed', price: 29800, region: 'CN', currency: 'CNY' },
  ];
  const allDlcs = [];
  for (let i = 1; i <= dlcCount; i++) {
    const id = `dlc/${i}`;
    allDlcs.push(id);
    offers.push({
      id: `sub/dlc-${i}`,
      items: [id],
      kind: 'fixed',
      price: dlcPrice,
      requires: ['base'],
      region: 'CN',
      currency: 'CNY',
    });
  }
  if (bundlePrice !== null) {
    offers.push({
      id: 'bundle/mega',
      items: allDlcs,
      kind: 'fixed',
      price: bundlePrice,
      requires: ['base'],
      region: 'CN',
      currency: 'CNY',
    });
  }
  return { allDlcs, offers };
}

test('solver-perf: 38 independent DLCs solve exactly and instantly via forced unique extraction', () => {
  const { allDlcs, offers } = makeLargeDlcGameOffers(38, null, 3000);
  const t0 = performance.now();
  const res = solveDetailed({
    owned: [],
    target: ['base', ...allDlcs],
    region: 'CN',
    currency: 'CNY',
    offers,
  });
  const ms = performance.now() - t0;

  assert.ok(res);
  assert.equal(res.exhaustive, true);
  assert.equal(res.cost, 29800 + 38 * 3000);
  assert.equal(res.ids.length, 39);
  assert.equal(res.ids[0], 'sub/base', 'base prerequisite must come first');
  assert.ok(ms < 500, `expected fast exact solve for 38 independent DLCs, took ${ms.toFixed(1)}ms`);
});

test('solver-perf: 38 DLCs + cheaper mega bundle solves exact optimal instantly via admissible A*', () => {
  const { allDlcs, offers } = makeLargeDlcGameOffers(38, 60000, 3800);
  const t0 = performance.now();
  const res = solveDetailed({
    owned: [],
    target: ['base', ...allDlcs],
    region: 'CN',
    currency: 'CNY',
    offers,
  });
  const ms = performance.now() - t0;

  assert.ok(res);
  assert.equal(res.exhaustive, true);
  assert.equal(res.cost, 29800 + 60000);
  assert.deepEqual(res.ids, ['sub/base', 'bundle/mega']);
  assert.ok(ms < 500, `expected fast A* solve for cheaper mega bundle, took ${ms.toFixed(1)}ms`);
});

test('solver-perf: 38 DLCs + overpriced mega bundle prunes bundle and solves exact solo total instantly', () => {
  const { allDlcs, offers } = makeLargeDlcGameOffers(38, 200000, 3000); // 38*3000 = 114000 < 200000
  const t0 = performance.now();
  const res = solveDetailed({
    owned: [],
    target: ['base', ...allDlcs],
    region: 'CN',
    currency: 'CNY',
    offers,
  });
  const ms = performance.now() - t0;

  assert.ok(res);
  assert.equal(res.exhaustive, true);
  assert.equal(res.cost, 29800 + 38 * 3000);
  assert.ok(!res.ids.includes('bundle/mega'));
  assert.ok(ms < 500, `expected fast UB-pruned exact solve, took ${ms.toFixed(1)}ms`);
});

test('solver-perf: unreachable target fails fast without exploring 60k states', () => {
  const { allDlcs, offers } = makeLargeDlcGameOffers(38, 60000, 3800);
  const t0 = performance.now();
  const res = solveDetailed({
    owned: [],
    target: ['base', ...allDlcs, 'dlc/missing-unpriced'],
    region: 'CN',
    currency: 'CNY',
    offers,
  });
  const ms = performance.now() - t0;

  assert.equal(res, null);
  assert.ok(ms < 200, `expected instant reachability failure, took ${ms.toFixed(1)}ms`);
});

test('solver-perf: small exact cross-check with together block, complete quotes, and non-exhaustive flag', () => {
  // Exactness check: forced extraction MUST NOT force an offer overlapping a together or complete offer
  const resTogether = solveDetailed({
    owned: [],
    target: ['base', 'dlcA', 'dlcB'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'base', items: ['base'], kind: 'fixed', price: 5000, region: 'CN', currency: 'CNY' },
      { id: 'a-pack', items: ['dlcA', 'shared'], kind: 'fixed', price: 4000, requires: ['base'], region: 'CN', currency: 'CNY' },
      { id: 'together', items: ['shared', 'dlcB'], kind: 'together', price: 1000, requires: ['base'], region: 'CN', currency: 'CNY' },
      { id: 'b-solo', items: ['dlcB'], kind: 'fixed', price: 3000, requires: ['base'], region: 'CN', currency: 'CNY' },
    ],
  });
  // Optimal: base (5000) -> together (1000, covers shared+dlcB) -> a-pack (4000, covers dlcA) = 10000
  // (Wrongly forcing a-pack first would block together and cost 5000+4000+3000 = 12000!)
  assert.deepEqual(resTogether?.cost, 10000);
  assert.equal(resTogether?.exhaustive, true);
  assert.deepEqual(resTogether?.ids, ['base', 'together', 'a-pack']);

  // Non-exhaustive fallback MUST explicitly label 非穷尽搜索 in recommend.ts
  const nowIso = '2026-12-26T10:00:00Z';
  const game = {
    appId: 999001,
    slug: 'app-999001',
    nameZh: 'Synthetic Large Game',
    nameEn: 'Synthetic Large Game',
    aliases: [],
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2026-01-01',
    shortSummary: 'Test',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/999001/header.jpg',
    imageAttribution: 'Test',
    storeUrl: 'https://store.steampowered.com/app/999001/',
    catalogVerifiedAt: nowIso,
    supportedRegions: ['CN'],
    baseEntitlementId: 'app/999001',
    caveats: [],
    dataTrust: 'complete',
    entitlements: [
      { id: 'app/999001', appId: 999001, nameZh: 'Base', nameEn: 'Base', category: 'base', evidence: { sourceUrl: 'https://store.steampowered.com/app/999001/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true } },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: `app/dlc-${i}`,
        appId: 1000 + i,
        nameZh: `DLC ${i}`,
        nameEn: `DLC ${i}`,
        category: 'gameplay',
        evidence: { sourceUrl: 'https://store.steampowered.com/app/999001/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true },
      })),
    ],
    offers: [
      {
        id: 'sub/base',
        entityKind: 'sub',
        steamId: 1,
        nameZh: 'Base',
        nameEn: 'Base',
        offerKind: 'fixed',
        grants: [{ entitlementId: 'app/999001', evidence: { sourceUrl: 'https://store.steampowered.com/sub/1/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true } }],
        requires: [],
        storeUrl: 'https://store.steampowered.com/sub/1/',
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 10000, sourceUrl: 'https://store.steampowered.com/sub/1/', sourceLabel: 'test', fetchedAt: nowIso, validUntil: '2026-12-27T10:00:00Z', purchasable: true } },
      },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: `sub/dlc-${i}`,
        entityKind: 'sub',
        steamId: 100 + i,
        nameZh: `DLC ${i}`,
        nameEn: `DLC ${i}`,
        offerKind: 'fixed',
        grants: [{ entitlementId: `app/dlc-${i}`, evidence: { sourceUrl: `https://store.steampowered.com/sub/${100 + i}/`, sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true } }],
        requires: ['app/999001'],
        storeUrl: `https://store.steampowered.com/sub/${100 + i}/`,
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 1000, sourceUrl: `https://store.steampowered.com/sub/${100 + i}/`, sourceLabel: 'test', fetchedAt: nowIso, validUntil: '2026-12-27T10:00:00Z', purchasable: true } },
      })),
      {
        id: 'bundle/mega',
        entityKind: 'bundle',
        steamId: 900,
        nameZh: 'Mega Bundle',
        nameEn: 'Mega Bundle',
        offerKind: 'fixed',
        grants: Array.from({ length: 18 }, (_, i) => ({ entitlementId: `app/dlc-${i}`, evidence: { sourceUrl: 'https://store.steampowered.com/bundle/900/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true } })),
        requires: ['app/999001'],
        storeUrl: 'https://store.steampowered.com/bundle/900/',
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 12000, sourceUrl: 'https://store.steampowered.com/bundle/900/', sourceLabel: 'test', fetchedAt: nowIso, validUntil: '2026-12-27T10:00:00Z', purchasable: true } },
      },
    ],
  };

  const t0 = performance.now();
  const rec = buildRecommendation(
    game,
    'CN',
    [],
    ['app/999001', ...Array.from({ length: 18 }, (_, i) => `app/dlc-${i}`)],
    {},
    Date.parse(nowIso) + 1000,
  );
  const ms = performance.now() - t0;
  assert.equal(rec.primary?.totalMinor, 22000);
  assert.deepEqual(rec.primary?.offerIds, ['sub/base', 'bundle/mega']);
  assert.equal(rec.alternatives.length, 1);
  assert.equal(rec.alternatives[0].totalMinor, 28000);
  assert.ok(ms < 500, `recommend.ts with 18 DLCs + mega bundle + alt should be fast, took ${ms.toFixed(1)}ms`);
});

// Independent exhaustive brute-force oracle for small graphs (no shared solver logic!)
function oracleStep(input, owned, o) {
  if (!o || o.available === false || o.expired === true || o.verified === false) return null;
  if (o.region !== input.region || o.currency !== input.currency) return null;
  if (!(o.requires ?? []).every((r) => owned.has(r))) return null;
  const missing = [...new Set(o.items)].filter((x) => !owned.has(x));
  if (missing.length === 0) return null;
  if (o.kind === 'together' && missing.length !== new Set(o.items).size) return null;
  let price;
  if (o.kind === 'complete') {
    const mKey = missing.slice().sort().join('\0');
    price = (o.quotes ?? []).find((q) => [...new Set(q.missing)].sort().join('\0') === mKey)?.price;
  } else {
    price = o.price;
  }
  if (!Number.isSafeInteger(price) || price < 0) return null;
  const next = new Set(owned);
  for (const x of missing) next.add(x);
  return { next, price };
}

function exhaustiveOracleCost(input) {
  const memo = new Map();
  const keyOf = (s) => [...s].sort().join('\0');
  const dfs = (owned) => {
    if (input.target.every((t) => owned.has(t))) return 0;
    const k = keyOf(owned);
    if (memo.has(k)) return memo.get(k);
    memo.set(k, Infinity); // cycle guard
    let best = Infinity;
    for (const o of input.offers) {
      const tr = oracleStep(input, owned, o);
      if (!tr) continue;
      const sub = dfs(tr.next);
      if (Number.isFinite(sub) && tr.price + sub < best) best = tr.price + sub;
    }
    memo.set(k, best);
    return best;
  };
  const ans = dfs(new Set(input.owned));
  return Number.isFinite(ans) ? ans : null;
}

function verifyWithOracle(input, res) {
  let state = new Set(input.owned);
  let pay = 0;
  for (const id of res.ids) {
    const o = input.offers.find((x) => x.id === id);
    const tr = oracleStep(input, state, o);
    assert.ok(tr, `Invalid step ${id} in plan ${JSON.stringify(res.ids)}`);
    state = tr.next;
    pay += tr.price;
  }
  assert.ok(input.target.every((t) => state.has(t)), `Incomplete plan ${JSON.stringify(res.ids)}`);
  assert.equal(pay, res.cost, `Cost mismatch: charged ${pay} vs reported ${res.cost}`);
}

test('solver-exact: minimal complete-bundle repros and multi-layer non-target unlock chains', () => {
  // Repro 1: empty owned, target [d], complete([a,d]) missing a=9, d=5, ad=23, fixed a=7 -> 7+5=12 (NOT 23!)
  const repro1 = {
    owned: [],
    target: ['d'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'complete-ad',
        items: ['a', 'd'],
        kind: 'complete',
        price: null,
        quotes: [
          { missing: ['a'], price: 9 },
          { missing: ['d'], price: 5 },
          { missing: ['a', 'd'], price: 23 },
        ],
        region: 'CN',
        currency: 'CNY',
      },
      { id: 'fix-a', items: ['a'], kind: 'fixed', price: 7, region: 'CN', currency: 'CNY' },
    ],
  };
  assert.equal(exhaustiveOracleCost(repro1), 12);
  const r1 = solveDetailed(repro1);
  assert.ok(r1);
  assert.equal(r1.exhaustive, true);
  assert.equal(r1.cost, 12);
  verifyWithOracle(repro1, r1);

  // Repro 2: empty owned, target [a], complete([a,c]) only quotes a=23, c=8 (NO [a,c] quote!), fixed c=9 -> 9+23=32 (NOT null!)
  const repro2 = {
    owned: [],
    target: ['a'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'complete-ac',
        items: ['a', 'c'],
        kind: 'complete',
        price: null,
        quotes: [
          { missing: ['a'], price: 23 },
          { missing: ['c'], price: 8 },
        ],
        region: 'CN',
        currency: 'CNY',
      },
      { id: 'fix-c', items: ['c'], kind: 'fixed', price: 9, region: 'CN', currency: 'CNY' },
    ],
  };
  assert.equal(exhaustiveOracleCost(repro2), 32);
  const r2 = solveDetailed(repro2);
  assert.ok(r2);
  assert.equal(r2.exhaustive, true);
  assert.equal(r2.cost, 32);
  verifyWithOracle(repro2, r2);

  // Multi-layer prerequisite unlocking non-target item inside complete bundle:
  // target [d], complete([a,d]) missing d=2, ad=50, fixed a=5 req [b], fixed b=4 -> 4+5+2=11
  const multiLayer = {
    owned: [],
    target: ['d'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'complete-ad',
        items: ['a', 'd'],
        kind: 'complete',
        price: null,
        quotes: [
          { missing: ['d'], price: 2 },
          { missing: ['a', 'd'], price: 50 },
        ],
        region: 'CN',
        currency: 'CNY',
      },
      { id: 'fix-a', items: ['a'], kind: 'fixed', price: 5, requires: ['b'], region: 'CN', currency: 'CNY' },
      { id: 'fix-b', items: ['b'], kind: 'fixed', price: 4, region: 'CN', currency: 'CNY' },
    ],
  };
  assert.equal(exhaustiveOracleCost(multiLayer), 11);
  const r3 = solveDetailed(multiLayer);
  assert.ok(r3);
  assert.equal(r3.exhaustive, true);
  assert.equal(r3.cost, 11);
  verifyWithOracle(multiLayer, r3);
});

test('solver-exact: 300 deterministic random small graphs match independent exhaustive oracle 100%', () => {
  let seed = 0x51ea131;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pool = ['a', 'b', 'c', 'd', 'e'];

  for (let tc = 0; tc < 300; tc++) {
    const owned = pool.filter(() => rand() < 0.2);
    const target = pool.filter(() => rand() < 0.45);
    if (target.length === 0) target.push(pool[randInt(0, pool.length - 1)]);

    const numOffers = randInt(2, 6);
    const offers = [];
    for (let i = 0; i < numOffers; i++) {
      const k = randInt(1, 3);
      const itemSet = new Set();
      while (itemSet.size < k) itemSet.add(pool[randInt(0, pool.length - 1)]);
      const items = [...itemSet];
      const kindRoll = rand();
      const kind = kindRoll < 0.55 ? 'fixed' : kindRoll < 0.78 ? 'together' : 'complete';
      const requires = [];
      if (rand() < 0.3) {
        const req = pool[randInt(0, pool.length - 1)];
        if (!itemSet.has(req)) requires.push(req);
      }

      if (kind === 'complete') {
        const quotes = [];
        const totalSubs = 1 << items.length;
        for (let mask = 1; mask < totalSubs; mask++) {
          if (rand() < 0.25) continue; // intentionally omit some quotes to test unlock paths!
          const missing = items.filter((_, bi) => (mask & (1 << bi)) !== 0);
          quotes.push({ missing, price: randInt(0, 30) });
        }
        offers.push({ id: `o${i}`, items, kind: 'complete', price: null, quotes, requires, region: 'CN', currency: 'CNY' });
      } else {
        offers.push({ id: `o${i}`, items, kind, price: randInt(0, 30), requires, region: 'CN', currency: 'CNY' });
      }
    }

    const input = { owned, target, region: 'CN', currency: 'CNY', offers };
    const want = exhaustiveOracleCost(input);
    const got = solveDetailed(input);
    if (want === null) {
      assert.equal(got, null, `Case ${tc}: expected null, got ${JSON.stringify(got)}\n${JSON.stringify(input)}`);
    } else {
      assert.ok(got !== null, `Case ${tc}: expected cost ${want}, got null\n${JSON.stringify(input)}`);
      assert.equal(got.exhaustive, true, `Case ${tc}: small graph must be exhaustive`);
      assert.equal(got.cost, want, `Case ${tc}: expected cost ${want}, got ${got.cost}\n${JSON.stringify(input)}`);
      verifyWithOracle(input, got);
    }
  }
});

test('solver-perf: dense overlapping 30-DLC graph respects memory/node cap and returns verified non-exhaustive plan', () => {
  const dlcIds = Array.from({ length: 30 }, (_, i) => `dlc/${i}`);
  const offers = [
    { id: 'base', items: ['base'], kind: 'fixed', price: 10000, region: 'CN', currency: 'CNY' },
    ...dlcIds.map((d, i) => ({
      id: `solo/${i}`,
      items: [d],
      kind: 'fixed',
      price: 1000 + (i % 5) * 100,
      requires: ['base'],
      region: 'CN',
      currency: 'CNY',
    })),
    // Overlapping 6-DLC packs that create a huge coupled search space
    ...Array.from({ length: 10 }, (_, b) => ({
      id: `pack/${b}`,
      items: dlcIds.slice(b * 2, b * 2 + 6),
      kind: 'fixed',
      price: 4500,
      requires: ['base'],
      region: 'CN',
      currency: 'CNY',
    })),
  ];

  const input = { owned: [], target: ['base', ...dlcIds], region: 'CN', currency: 'CNY', offers, maxNodes: 2 };
  const t0 = performance.now();
  const res = solveDetailed(input);
  const ms = performance.now() - t0;

  assert.ok(res !== null, 'must return a verified feasible fallback plan, never null');
  assert.equal(res.exhaustive, false, 'capped dense graph must mark exhaustive=false');
  verifyWithOracle(input, res);
  assert.ok(ms < 1000, `bounded search must finish quickly, took ${ms.toFixed(1)}ms`);
});

test('recommend: reused baseEval keeps primary/alternatives exact and isolates ownership changes', () => {
  const nowIso = '2026-12-26T10:00:00Z';
  const mkEv = (url) => ({ sourceUrl: url, sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true });
  const game = {
    appId: 999002,
    slug: 'app-999002',
    nameZh: 'Synthetic Complete Bundle Game',
    nameEn: 'Synthetic Complete Bundle Game',
    aliases: [],
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2026-01-01',
    shortSummary: 'Test',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/999002/header.jpg',
    imageAttribution: 'Test',
    storeUrl: 'https://store.steampowered.com/app/999002/',
    catalogVerifiedAt: nowIso,
    supportedRegions: ['CN'],
    baseEntitlementId: 'app/999002',
    caveats: [],
    dataTrust: 'estimated',
    entitlements: [
      { id: 'app/999002', appId: 999002, nameZh: 'Base', nameEn: 'Base', category: 'base', evidence: mkEv('https://store.steampowered.com/app/999002/') },
      { id: 'app/d1', appId: 9101, nameZh: 'DLC 1', nameEn: 'DLC 1', category: 'gameplay', evidence: mkEv('https://store.steampowered.com/app/9101/') },
      { id: 'app/d2', appId: 9102, nameZh: 'DLC 2', nameEn: 'DLC 2', category: 'gameplay', evidence: mkEv('https://store.steampowered.com/app/9102/') },
      { id: 'app/d3', appId: 9103, nameZh: 'DLC 3', nameEn: 'DLC 3', category: 'gameplay', evidence: mkEv('https://store.steampowered.com/app/9103/') },
    ],
    offers: [
      {
        id: 'sub/base',
        entityKind: 'sub',
        steamId: 1,
        nameZh: 'Base',
        nameEn: 'Base',
        offerKind: 'fixed',
        grants: [{ entitlementId: 'app/999002', evidence: mkEv('https://store.steampowered.com/sub/1/') }],
        requires: [],
        storeUrl: 'https://store.steampowered.com/sub/1/',
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 10000, sourceUrl: 'https://store.steampowered.com/sub/1/', sourceLabel: 'test', fetchedAt: nowIso, validUntil: '2026-12-27T10:00:00Z', purchasable: true } },
      },
      ...[1, 2, 3].map((i) => ({
        id: `sub/d${i}`,
        entityKind: 'sub',
        steamId: 10 + i,
        nameZh: `DLC ${i}`,
        nameEn: `DLC ${i}`,
        offerKind: 'fixed',
        grants: [{ entitlementId: `app/d${i}`, evidence: mkEv(`https://store.steampowered.com/sub/${10 + i}/`) }],
        requires: ['app/999002'],
        storeUrl: `https://store.steampowered.com/sub/${10 + i}/`,
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 3000, sourceUrl: `https://store.steampowered.com/sub/${10 + i}/`, sourceLabel: 'test', fetchedAt: nowIso, validUntil: '2026-12-27T10:00:00Z', purchasable: true } },
      })),
      {
        id: 'bundle/cyc',
        entityKind: 'bundle',
        steamId: 500,
        nameZh: 'Complete Set',
        nameEn: 'Complete Set',
        offerKind: 'complete',
        grants: [1, 2, 3].map((i) => ({ entitlementId: `app/d${i}`, evidence: mkEv('https://store.steampowered.com/bundle/500/') })),
        requires: ['app/999002'],
        storeUrl: 'https://store.steampowered.com/bundle/500/',
        prices: {
          CN: {
            region: 'CN',
            currency: 'CNY',
            priceMinor: 7200,
            sourceUrl: 'https://store.steampowered.com/bundle/500/',
            sourceLabel: 'test',
            fetchedAt: nowIso,
            validUntil: '2026-12-27T10:00:00Z',
            purchasable: true,
            isEstimated: true,
            completeItems: [1, 2, 3].map((i) => ({
              packageId: 10 + i,
              entitlementIds: [`app/d${i}`],
              priceMinor: 2400,
              basePriceMinor: 3000,
              finalPriceMinor: 3000,
            })),
          },
        },
      },
    ],
  };

  const target = ['app/999002', 'app/d1', 'app/d2', 'app/d3'];
  const nowMs = Date.parse(nowIso) + 1000;

  // Call 1: unowned -> Base(10000) + Complete Set(7200) = 17200; Alt without bundle = Base + 3 solos = 19000
  const rUnowned1 = buildRecommendation(game, 'CN', [], target, {}, nowMs);
  assert.equal(rUnowned1.primary?.totalMinor, 17200);
  assert.deepEqual(rUnowned1.primary?.offerIds, ['sub/base', 'bundle/cyc']);
  assert.equal(rUnowned1.primary?.usesEstimatedPrice, true);
  assert.equal(rUnowned1.alternatives.length, 1);
  assert.equal(rUnowned1.alternatives[0].totalMinor, 19000);

  // Call 2: owns base + d1 -> Complete Set deducts d1 => 4800; Alt = d2 + d3 = 6000
  const rOwnedSome = buildRecommendation(game, 'CN', ['app/999002', 'app/d1'], target, {}, nowMs);
  assert.equal(rOwnedSome.primary?.totalMinor, 4800);
  assert.deepEqual(rOwnedSome.primary?.offerIds, ['bundle/cyc']);
  assert.equal(rOwnedSome.alternatives.length, 1);
  assert.equal(rOwnedSome.alternatives[0].totalMinor, 6000);

  // Call 3: back to unowned -> must produce identical primary & alternative (zero state pollution!)
  const rUnowned2 = buildRecommendation(game, 'CN', [], target, {}, nowMs);
  assert.equal(rUnowned2.primary?.totalMinor, 17200);
  assert.deepEqual(rUnowned2.primary?.offerIds, ['sub/base', 'bundle/cyc']);
  assert.equal(rUnowned2.alternatives.length, 1);
  assert.equal(rUnowned2.alternatives[0].totalMinor, 19000);

  // Call 4: owns everything under partial trust -> must NOT claim 已拥有目标内容 or 无需再买
  const partialGame = { ...game, dataTrust: 'partial', unknownContents: ['未知版本'] };
  const rPartialOwned = buildRecommendation(partialGame, 'CN', target, target, {}, nowMs);
  assert.equal(rPartialOwned.alreadySatisfied, true);
  assert.equal(rPartialOwned.hasIncompleteCoverage, true);
  assert.equal(rPartialOwned.primary?.label, '已知项已齐');
  assert.equal(rPartialOwned.primary?.isOptimalLabel, '含未核实内容');
});
