import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';
const now = Date.parse('2026-12-27T12:00:00Z');
const evidence = { humanVerified: true, sourceLabel: 'test' };
function offer(id, items, cost, price = {}, fields = {}) {
  return {
    id,
    nameZh: id,
    nameEn: id,
    offerKind: 'fixed',
    requires: [],
    grants: items.map((entitlementId) => ({ entitlementId, evidence })),
    prices: {
      CN: {
        region: 'CN',
        currency: 'CNY',
        priceMinor: cost,
        purchasable: true,
        fetchedAt: new Date(now - 9000).toISOString(),
        validUntil: new Date(now + 60000).toISOString(),
        ...price,
      },
    },
    ...fields,
  };
}
function record(...offers) {
  return {
    appId: 1,
    baseEntitlementId: 'a',
    entitlements: ['a', 'b', 'c', 'p', 'q'].map((id) => ({
      id,
      category: id === 'a' ? 'base' : 'story',
      evidence,
    })),
    offers,
  };
}
function both(game, targetIds = ['a'], directOwnedIds = [], manual = {}) {
  return [
    buildRecommendation(game, 'CN', directOwnedIds, targetIds, manual, now).primary?.totalMinor,
    solveShoppingCart([{ game, targetIds, directOwnedIds }], 'CN', 'budget', manual, now).lines.at(0)?.priceMinor,
  ];
}
for (const bad of [
  { region: 'US' },
  { currency: 'USD' },
  { validUntil: 'bad' },
  { validUntil: new Date(now).toISOString() },
  { promoEndsAt: new Date(now).toISOString() },
  { promoEndsAt: 'invalid' },
  { priceMinor: 0 },
]) {
  test('invalid quote excluded in both views ' + JSON.stringify(bad), () => {
    assert.deepEqual(both(record(offer('x', ['a'], 5, bad))), [undefined, undefined]);
  });
}
test('manual price cannot override non-purchasable status', () => {
  assert.deepEqual(
    both(record(offer('x', ['a'], 5, { purchasable: false })), ['a'], [], {
      'CN:x': { currency: 'CNY', region: 'CN', priceMinor: 1 },
    }),
    [undefined, undefined],
  );
});
test('nested passes cover purchased and owned content transitively', () => {
  const g = record(offer('pass', ['p'], 410), offer('single', ['c'], 700));
  g.entitlements[3].includes = ['q'];
  g.entitlements[4].includes = ['c'];
  assert.deepEqual(both(g, ['c']), [410, 410]);
  assert.equal(buildRecommendation(g, 'CN', ['p'], ['c'], {}, now).alreadySatisfied, true);
  g.entitlements[2].isCrossGame = true;
  assert.ok(!getGoalTargetIds(g, 'story', []).includes('c'));
});
test('line items reflect purchase order and sum to the exact CTS total', () => {
  const g = record(
    offer('single', ['a'], 20),
    offer(
      'set',
      ['a', 'b'],
      200,
      { completeItems: ['a', 'b'].map((id, i) => ({ packageId: i + 1, priceMinor: 100, entitlementIds: [id] })) },
      { offerKind: 'complete' },
    ),
  );
  const r = buildRecommendation(g, 'CN', [], ['a', 'b'], {}, now);
  assert.equal(r.primary.totalMinor, 120);
  assert.deepEqual(
    r.primary.offers.map((o) => o.priceMinor),
    [20, 100],
  );
  assert.ok(!r.primary.duplicateIds.includes('a'));
  for (const p of [r.primary, ...r.alternatives])
    assert.equal(
      p.offers.reduce((s, x) => s + x.priceMinor, 0),
      p.totalMinor,
    );
});
test('unverified eligibility and estimated fixed quotes never claim verified lowest', () => {
  for (const x of [
    offer('x', ['a'], 12, {}, { purchaseEligibility: 'unverified' }),
    offer('x', ['a'], 12, { isEstimated: true }),
  ]) {
    const g = record(x);
    assert.doesNotMatch(buildRecommendation(g, 'CN', [], ['a'], {}, now).primary?.isOptimalLabel ?? '', /最低/);
    assert.equal(
      solveShoppingCart([{ game: g, targetIds: ['a'], directOwnedIds: [] }], 'CN', 'budget', {}, now)
        .confirmedTotalMinor,
      0,
    );
  }
});
test('same product on two pages uses the newer current price, independent of list order', () => {
  const a = record(offer('shared', ['a', 'b'], 600, { validUntil: '2020-01-01' }));
  const b = { ...record(offer('shared', ['a', 'b'], 700)), appId: 2 };
  const entries = [a, b].map((game, i) => ({ game, targetIds: [i ? 'b' : 'a'], directOwnedIds: [] }));
  for (const input of [entries, [...entries].reverse()])
    assert.equal(solveShoppingCart(input, 'CN', 'budget', {}, now).combinedTotalMinor, 700);
});
test('conflicting offer types cannot bypass a together ownership restriction', () => {
  const a = record(offer('shared', ['a', 'b'], 600));
  const b = { ...record(offer('shared', ['a', 'b'], 600, {}, { offerKind: 'together' })), appId: 2 };
  const entries = [a, b].map((game, i) => ({ game, targetIds: [i ? 'b' : 'a'], directOwnedIds: ['a'] }));
  assert.deepEqual(solveShoppingCart(entries, 'CN', 'budget', {}, now).lines, []);
});

// Independent enumeration of legal checkout sequences using plain sets and the original
// offer records. No solver internals, priority queues, masks or quote builders.
test('2048 consumer scenarios match independent checkout enumeration in single and joint views', () => {
  let state = 0x019ac32;
  const rnd = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
  const universe = ['a', 'b', 'c', 'p'];
  const subset = () => universe.filter(() => rnd(3) === 0);
  const includes = (ids) => new Set(ids.includes('p') ? [...ids, 'c'] : ids);
  for (let i = 0; i < 2048; i++) {
    const initial = subset(),
      targets = subset();
    if (!targets.length) targets.push(universe[rnd(4)]);
    const rows = Array.from({ length: 6 }, (_, j) => {
      const ids = subset();
      if (!ids.length) ids.push(universe[rnd(4)]);
      const kind = ['complete', 'fixed', 'together'][rnd(3)];
      const requires = rnd(4) === 0 ? [universe[rnd(4)]] : [];
      const items = ids.map((id, k) => ({
        packageId: j * 10 + k + 1,
        entitlementIds: [id],
        priceMinor: 1 + rnd(500),
      }));
      const price = items.reduce((v, x) => v + x.priceMinor, 0);
      return offer(
        'x' + j,
        ids,
        price,
        {
          completeItems: kind === 'complete' ? items : undefined,
          purchasable: rnd(12) !== 0,
          currency: rnd(12) ? 'CNY' : 'USD',
          region: rnd(12) ? 'CN' : 'JP',
          validUntil: new Date(now + (rnd(10) ? 60000 : -1)).toISOString(),
        },
        { offerKind: kind, requires },
      );
    });
    const g = record(...rows);
    g.entitlements[3].includes = ['c'];
    function pay(o, owned) {
      const s = o.prices.CN;
      if (
        s.currency !== 'CNY' ||
        s.region !== 'CN' ||
        !s.purchasable ||
        Date.parse(s.validUntil) <= now ||
        o.requires.some((x) => !owned.has(x))
      )
        return;
      const grants = includes(o.grants.map((x) => x.entitlementId));
      const add = [...grants].filter((x) => !owned.has(x));
      if (!add.length || (o.offerKind === 'together' && grants.size !== add.length)) return;
      const cost = s.completeItems
        ? s.completeItems
            .filter((x) => x.entitlementIds.some((id) => !owned.has(id)))
            .reduce((sum, x) => sum + x.priceMinor, 0)
        : s.priceMinor;
      return { cost, owned: new Set([...owned, ...add]) };
    }
    const done = (owned) => targets.every((x) => owned.has(x));
    function visit(owned) {
      if (done(owned)) return 0;
      let best = Infinity;
      for (const o of rows) {
        const next = pay(o, owned);
        if (next) best = Math.min(best, next.cost + visit(next.owned));
      }
      return best;
    }
    const expected = visit(includes(initial));
    const g2 = { ...g, appId: 2, baseEntitlementId: 'b', offers: rows.slice(3) };
    const cart = solveShoppingCart(
      [
        {
          game: { ...g, offers: rows.slice(0, 3) },
          directOwnedIds: initial,
          targetIds: targets.filter((x) => x !== 'b'),
        },
        { game: g2, directOwnedIds: [], targetIds: targets.filter((x) => x === 'b') },
      ],
      'CN',
      'budget',
      {},
      now,
    );
    const primary = buildRecommendation(g, 'CN', initial, targets, {}, now).primary;
    const input = () =>
      JSON.stringify({
        i,
        initial,
        targets,
        rows: rows.map((o) => [
          o.offerKind,
          o.grants.map((x) => x.entitlementId),
          o.requires,
          o.prices.CN.priceMinor,
        ]),
      });
    for (const [cost, lines] of [
      [primary?.totalMinor ?? Infinity, primary?.offers],
      [cart.unpricedTargetIds.length ? Infinity : cart.combinedTotalMinor, cart.lines],
    ]) {
      if (cost !== expected) assert.fail(input() + ' expected ' + expected + ', got ' + cost);
      if (expected === Infinity) continue;
      let paid = 0,
        owned = includes(initial);
      for (const line of lines) {
        const next = pay(
          rows.find((o) => o.id === line.offer.id),
          owned,
        );
        if (!next || next.cost !== line.priceMinor) assert.fail(input());
        paid += next.cost;
        owned = next.owned;
      }
      if (!done(owned) || paid !== expected) assert.fail(input());
    }
  }
});

test('CTS cannot spend a mismatched or duplicated price breakdown', () => {
  for (const [price, packages] of [
    [999, [1, 2]],
    [200, [1, 1]],
  ]) {
    const g = record(
      offer(
        'set',
        ['a', 'b'],
        price,
        {
          completeItems: packages.map((packageId, i) => ({
            packageId,
            priceMinor: 100,
            entitlementIds: [i ? 'b' : 'a'],
          })),
        },
        { offerKind: 'complete' },
      ),
    );
    assert.deepEqual(both(g, ['a', 'b']), [undefined, undefined]);
  }
});

test('incomplete personalized bundles are excluded consistently from both calculators', () => {
  const g = record(
    offer(
      'pack',
      ['a'],
      200,
      { completeItems: [{ packageId: 99, entitlementIds: ['a'], priceMinor: 200 }] },
      { offerKind: 'complete', contentsIncomplete: true },
    ),
  );
  assert.deepEqual(both(g), [undefined, undefined]);
});
test('a newer explicit delisting wins over an older valid snapshot in any cart order', () => {
  const old = record(offer('shared', ['a', 'b'], 800));
  const blocked = {
    ...record(
      offer('shared', ['a', 'b'], null, { purchasable: false, fetchedAt: new Date(now - 2000).toISOString() }),
    ),
    appId: 2,
  };
  const entries = [old, blocked].map((game, i) => ({ game, targetIds: [i ? 'b' : 'a'], directOwnedIds: [] }));
  for (const order of [entries, [...entries].reverse()])
    assert.deepEqual(solveShoppingCart(order, 'CN', 'budget', {}, now).lines, []);
});
