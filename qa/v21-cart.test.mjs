import test from 'node:test';
import assert from 'node:assert/strict';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';

const now = Date.parse('2026-01-01T00:00:00Z');
const newPrice = (priceMinor) => ({
  region: 'CN',
  currency: 'CNY',
  priceMinor,
  purchasable: true,
  fetchedAt: new Date(now).toISOString(),
  validUntil: new Date(now + 60000).toISOString(),
});
function product(steamId, price, grants, requires = []) {
  return {
    id: 'sub/' + steamId,
    entityKind: 'sub',
    steamId,
    nameZh: 'Product ' + steamId,
    storeUrl: 'https://store.steampowered.com/sub/' + steamId + '/',
    offerKind: 'fixed',
    grants: grants.map((entitlementId) => ({ entitlementId })),
    requires,
    prices: { CN: newPrice(price) },
  };
}
const dlc = 'app/103';
function entry(appId, price, directOwnedIds = [], targetIds = [dlc]) {
  const base = 'app/' + appId;
  const game = {
    appId,
    baseEntitlementId: base,
    storeScope: { launcherId: 100 },
    entitlements: [
      { id: base, appId, category: 'base', isFree: price === 0 },
      { id: dlc, appId: 103, category: 'cosmetic', compatibleTitles: [101, 102] },
    ],
    offers: [product(appId, price, [base]), product(103, 899, [dlc], [base])],
  };
  return { game, directOwnedIds, targetIds };
}

test('a shared launcher DLC uses one compatible entry even when the other title has no target', () => {
  const paid = entry(101, 8000, [], []);
  const free = entry(102, 0, ['app/102']);
  for (const mode of ['budget', 'complete_content']) {
    for (const rows of [
      [paid, free],
      [free, paid],
    ]) {
      const r = solveShoppingCart(rows, 'CN', mode, {}, now);
      assert.equal(r.combinedTotalMinor, 899);
      assert.deepEqual(
        r.lines.map((line) => line.offerId),
        ['sub/103'],
      );
      assert.equal(r.lines[0].offer.id, 'sub/103');
      assert.deepEqual(r.lines[0].offer.requires, ['app/102']);
      assert.equal(r.lines[0].storeUrl, 'https://store.steampowered.com/sub/103/');
      assert.deepEqual(r.lines[0].coveredGameAppIds, [102]);
      assert.deepEqual(r.crossGameOfferIds, []);
    }
  }
});
test('two works requesting the same SKU pay only once, with a valid prerequisite acquired first', () => {
  const r = solveShoppingCart([entry(101, 8000), entry(102, 0)], 'CN', 'budget', {}, now);
  assert.deepEqual(
    r.lines.map((line) => [line.offerId, line.priceMinor]),
    [
      ['sub/102', 0],
      ['sub/103', 899],
    ],
  );
  assert.deepEqual(r.crossGameOfferIds, ['sub/103']);
  assert.equal(r.combinedTotalMinor, 899);
  const both = [entry(101, 8000, [], ['app/101', dlc]), entry(102, 1000, [], ['app/102', dlc])];
  const all = solveShoppingCart(both, 'CN', 'budget', {}, now);
  assert.equal(all.combinedTotalMinor, 9899);
  assert.equal(all.lines.filter((line) => line.offerId === 'sub/103').length, 1);
  const owned = solveShoppingCart([entry(101, 8000, [dlc], []), entry(102, 1000)], 'CN', 'budget', {}, now);
  assert.equal(owned.alreadySatisfied, true);
  assert.equal(owned.combinedTotalMinor, 0);
});
test('cross-game packs still require both parent games without explicit shared rights', () => {
  for (const change of [
    (other) => {
      other.storeScope.launcherId = 600;
    },
    (other) => {
      other.entitlements[1].compatibleTitles = [102];
    },
    (other) => {
      other.offers[1].requires.push('app/101');
    },
    (other) => {
      other.offers[1].grants.push({ entitlementId: 'app/105' });
    },
  ]) {
    const a = entry(101, 8000);
    const b = entry(102, 5000, ['app/102']);
    change(b.game);
    const report = solveShoppingCart([a, b], 'CN', 'budget', {}, now);
    assert.equal(report.combinedTotalMinor, 8899);
    assert.deepEqual(
      report.lines.map((line) => line.offerId),
      ['sub/101', 'sub/103'],
    );
  }
});
const bundleId = 'bundle/600';
const quote = (missingIds) => ({
  ['CN:' + bundleId]: { ...newPrice(77), updatedAt: new Date(now).toISOString(), missingIds },
});
function personal() {
  const row = entry(101, 700, ['app/101'], ['app/101', dlc]);
  const offer = product(600, 650, ['app/101', dlc]);
  Object.assign(offer, { id: bundleId, entityKind: 'bundle', offerKind: 'complete' });
  offer.prices.CN.completeItems = [
    { packageId: 11, entitlementIds: ['app/101'], priceMinor: 500 },
    { packageId: 12, entitlementIds: [dlc], priceMinor: 150 },
  ];
  row.game.offers = [offer];
  return row;
}
test('personal complete quotes expire when the exact missing set changes, including in joined carts', () => {
  const row = personal();
  const run = (inputs, quotes) => solveShoppingCart(inputs, 'CN', 'budget', quotes, now);
  assert.equal(run([row], quote([dlc])).manualTotalMinor, 77);
  row.directOwnedIds = [];
  for (const old of [quote([dlc]), quote(), quote(['app/101', 'app/101']), quote(['app/101', 'other'])]) {
    const r = run([row], old);
    assert.equal(r.combinedTotalMinor, 650);
    assert.equal(r.manualTotalMinor, 0);
  }
  const other = entry(102, 1000, ['app/101'], []);
  assert.equal(run([row, other], quote(['app/101', dlc])).combinedTotalMinor, 150);
  row.game.storeScope = undefined;
  assert.equal(run([row], quote()).manualTotalMinor, 77);
});
test('a matching manual quote is unusable after buying an earlier prerequisite changes its missing set', () => {
  const row = personal();
  row.directOwnedIds = [];
  row.targetIds.push('app/500');
  row.game.entitlements.push({ id: 'app/500', appId: 500 });
  const pack = row.game.offers[0];
  pack.requires = ['app/500'];
  row.game.offers.push(product(999, 1000, ['app/101', 'app/500']), product(800, 300, [dlc]));
  const r = solveShoppingCart([row], 'CN', 'budget', quote(['app/101', dlc]), now);
  assert.equal(r.combinedTotalMinor, 1300);
  assert.equal(r.manualTotalMinor, 0);
});

test('manual prices for a shared package still use its public ID and do not bypass prerequisites', () => {
  const rows = [entry(101, 8000), entry(102, 1500)];
  const manual = {
    'CN:sub/103': { region: 'CN', currency: 'CNY', priceMinor: 511, updatedAt: new Date(now).toISOString() },
  };
  const report = solveShoppingCart(rows, 'CN', 'budget', manual, now);
  assert.equal(report.combinedTotalMinor, 2011);
  assert.equal(report.manualTotalMinor, 511);
  assert.deepEqual(
    report.lines.map((line) => line.offerId),
    ['sub/102', 'sub/103'],
  );
  assert.equal(report.lines[1].offer.id, 'sub/103');
  assert.deepEqual(report.lines[1].offer.requires, ['app/102']);
});
test('an expanded seasonal entitlement invalidates an older direct-only quote', () => {
  const row = personal();
  row.game.entitlements[1].includes = ['app/580'];
  row.game.entitlements.push({ id: 'app/580', appId: 580, category: 'story' });
  const run = (ids) => solveShoppingCart([row], 'CN', 'budget', quote(ids), now);
  assert.equal(run([dlc]).combinedTotalMinor, 150);
  assert.equal(run(['app/580', dlc]).manualTotalMinor, 77);
});
