import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadResponse, evidenceDir } from './large-store-cases.mjs';
import { minimum, expectedTargets, replayPlan } from './large-store-oracle.mjs';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';
const output = process.env.AUDIT_RESULT_DIR ?? evidenceDir;
const games = [227300, 270880].map(loadResponse);
const merged = {
  appId: 'both',
  offers: [...new Map(games.flatMap((x) => x.offers.map((o) => [o.id, o]))).values()],
  entitlements: games.flatMap((x) => x.entitlements.filter((e) => !e.isCrossGame)),
};
const now = Math.max(...games.map((g) => Date.parse(g.catalogVerifiedAt)));
const results = [];
for (const goal of ['story', 'playable', 'all_dlc'])
  for (const initial of [
    [],
    ['app/227300'],
    ['app/227300', 'app/270880'],
    ['app/227300', 'app/270880', 'app/4159240'],
  ]) {
    const req = games.map((g) => ({
      game: g,
      targetIds: expectedTargets(g, goal),
      directOwnedIds: initial.filter((i) => g.entitlements.some((e) => !e.isCrossGame && e.id === i)),
    }));
    const targets = req.flatMap((r) => r.targetIds);
    const t0 = performance.now();
    const so = solveShoppingCart(req, 'CN', 'budget', {}, now);
    const elapsed = Math.round(performance.now() - t0);
    const m = await minimum(merged, initial, targets, now);
    const cost = so.combinedTotalMinor;
    console.log(
      goal,
      initial.length,
      elapsed,
      cost,
      m.cost,
      so.exhaustive,
      so.lines.length,
      so.crossGameOfferIds.length,
    );
    const actual = replayPlan(merged, initial, targets, { offers: so.lines, totalMinor: cost }, now);
    results.push({
      goal,
      initial,
      elapsed,
      actual: actual.total,
      expected: m.cost,
      exhaustive: so.exhaustive,
      lines: actual.history,
      crossGameOfferIds: so.crossGameOfferIds,
    });
    fs.writeFileSync(output + '/joint.json', JSON.stringify(results, null, 2));
    assert.equal(actual.total, m.cost, 'joint planner differs from HiGHS');
    assert(so.exhaustive, 'joint search exhausted');
  }

// Cross-check a shared DLC against Steam's own parent list and purchase option.
const primary = loadResponse(1938090);
const work = primary.storeScope.titles.find((g) => g.appId === 4435490);
const freeWork = primary.storeScope.titles.find((g) => g.appId === 1962663);
const shared = fs
  .readdirSync(evidenceDir)
  .filter((file) => file.startsWith('kids-1938090-') && file.endsWith('.json'))
  .flatMap((file) => JSON.parse(fs.readFileSync(evidenceDir + '/' + file)).response.store_items)
  .find((item) => item.id === 5092360);
for (const g of [work, freeWork]) {
  assert(shared.related_items.dlc_parent_appids.includes(g.appId));
}
const sku = shared.purchase_options.find((p) => p.packageid === 1764363);
const sharedPrice = Number(sku.final_price_in_cents);
assert(sharedPrice > 0);
const sharedKey = 'sub/' + sku.packageid;
const sharedTarget = ['app/' + shared.id];
const sharedChecks = [];
for (const ownsFree of [false, true]) {
  for (const bothWantDlc of [false, true]) {
    const req = [
      { game: work, directOwnedIds: [], targetIds: bothWantDlc ? sharedTarget : [] },
      { game: freeWork, directOwnedIds: ownsFree ? [freeWork.baseEntitlementId] : [], targetIds: sharedTarget },
    ];
    const report = solveShoppingCart(req, 'CN', 'budget', {}, Date.parse(primary.catalogVerifiedAt));
    assert(report.exhaustive);
    assert.equal(report.combinedTotalMinor, sharedPrice);
    const steps = report.lines.map((line) => line.offerId);
    assert.deepEqual(steps, ownsFree ? [sharedKey] : ['app/free-1962663', sharedKey]);
    const last = report.lines.at(-1);
    assert.equal(last.priceMinor, sharedPrice);
    assert.deepEqual(last.offer.requires, [freeWork.baseEntitlementId]);
    assert.equal(new URL(last.storeUrl).pathname, '/' + sharedKey + '/');
    assert.deepEqual(report.crossGameOfferIds, bothWantDlc ? [sharedKey] : []);
    sharedChecks.push({ ownsFree, bothWantDlc, steps, total: report.combinedTotalMinor });
  }
}

// Model a local quote using one actual remaining line from the Store HTML.
// That explicit amount must not buy the whole set when the user clears ownership.
const html = JSON.parse(fs.readFileSync(evidenceDir + '/bundle-58354.json'));
const encoded = html.match(/data-ds-bundle-data="([^"]+)"/)[1];
const bundle = JSON.parse(encoded.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
const parts = bundle.m_rgItems;
const fullPrice = parts.reduce((sum, part) => sum + part.m_nFinalPriceWithBundleDiscount, 0);
const remaining = parts.find((part) => part.m_rgIncludedAppIDs.includes(2579670));
assert.deepEqual(remaining.m_rgIncludedAppIDs, [2579670]);
const onePrice = remaining.m_nFinalPriceWithBundleDiscount;
assert(onePrice > 0 && onePrice < fullPrice);
const allIds = parts.flatMap((part) => part.m_rgIncludedAppIDs.map((id) => 'app/' + id));
const lastId = 'app/2579670';
const quote = {
  'CN:bundle/58354': {
    region: 'CN',
    currency: 'CNY',
    priceMinor: onePrice,
    missingIds: [lastId],
    updatedAt: games[0].catalogVerifiedAt,
  },
};
const quoteChecks = [];
for (const hasOthers of [true, false]) {
  const directOwnedIds = hasOthers ? allIds.filter((k) => k !== lastId) : [];
  const req = [{ game: games[0], directOwnedIds, targetIds: allIds }];
  const report = solveShoppingCart(req, 'CN', 'budget', quote, now);
  assert(report.exhaustive);
  assert.equal(report.manualTotalMinor, hasOthers ? onePrice : 0);
  assert.equal(report.combinedTotalMinor, hasOthers ? onePrice : fullPrice);
  assert.deepEqual(
    report.lines.map((line) => line.offerId),
    ['bundle/58354'],
  );
  quoteChecks.push({ hasOthers, manual: report.manualTotalMinor, total: report.combinedTotalMinor });
}
console.log('Shared-license and personal quote verification', sharedChecks.length, quoteChecks.length);
fs.writeFileSync(output + '/joint-extra.json', JSON.stringify({ sharedChecks, quoteChecks }, null, 2));
