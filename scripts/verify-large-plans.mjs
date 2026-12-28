// Usage after npm run build:solver and replay-large-store.mjs.
// Optional input directory contains untouched Worker responses saved by Chromium.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { closeRights, expectedTargets, minimum, replayPlan } from './large-store-oracle.mjs';
import { roots, loadResponse, evidenceDir } from './large-store-cases.mjs';
const output = process.env.AUDIT_RESULT_DIR ?? evidenceDir;
fs.mkdirSync(output, { recursive: true });
const out = [];
let discrepancies = 0,
  checked = 0;
for (const id of roots) {
  const parent = loadResponse(id);
  for (const game of parent.storeScope.titles ?? [parent]) {
    const now = Date.parse(game.catalogVerifiedAt);
    const base = game.baseEntitlementId;
    const basic = game.offers.find(
      (o) => o.editionTier === 'base' && o.grants.some((g) => g.entitlementId === base),
    );
    assert(basic, 'base ' + game.appId);
    const candidate = game.offers.filter((o) => o.isEditionPreset && o.id !== basic.id);
    const advanced =
      candidate.find((o) => o.editionTier === 'expansion') ??
      candidate.find((o) => o.grants.length > 1) ??
      candidate[0];
    const plus = advanced ? [...new Set([base, ...advanced.grants.map((x) => x.entitlementId)])] : null;
    const report = { id, appId: game.appId, basic: basic.id, premium: advanced?.id, scenarios: [] };
    const check = async (label, owned, goal, custom = []) => {
      try {
        const target = goal === 'custom' ? custom.slice().sort() : expectedTargets(game, goal);
        assert.deepEqual(getGoalTargetIds(game, goal, custom).sort(), target, 'goal discrepancy');
        const result = buildRecommendation(game, 'CN', owned, target, {}, now);
        assert.deepEqual(result.ownedIds.slice().sort(), closeRights(game, owned).sort());
        const answer = await minimum(game, owned, target, now);
        assert.notEqual(answer.cost, null, 'unreachable benchmark');
        const { total, history } = replayPlan(game, owned, target, result.primary, now);
        assert.equal(total, answer.cost, 'oracle vs observed for ' + game.appId + ' ' + label + ' ' + goal);
        for (const alt of result.alternatives) {
          const altCost = replayPlan(game, owned, target, alt, now).total;
          assert(altCost >= answer.cost, 'alternative price below minimum');
        }
        if (!result.alreadySatisfied) {
          assert(result.primary.exhaustive, 'search truncated');
          assert(!result.primary.usesManualQuote);
          if (result.primary.usesEstimatedPrice || result.hasIncompleteCoverage)
            assert.doesNotMatch(result.primary.isOptimalLabel, /最低/);
        }
        const row = {
          label,
          goal,
          initial: owned,
          targets: target.length,
          total,
          certificate: answer.certificate,
          steps: history,
          oracleSteps: answer.ordered,
          replayedAlternatives: result.alternatives.length,
        };
        report.scenarios.push(row);
        checked++;
        return row;
      } catch (e) {
        discrepancies++;
        console.error(game.appId, label, goal, e.message.slice(0, 300));
      }
    };
    const allTargets = expectedTargets(game, 'all_dlc');
    const before = buildRecommendation(game, 'CN', [base], allTargets, {}, now).primary;
    const single = game.entitlements.filter(
      (e) =>
        e.appId &&
        e.id !== base &&
        !e.isCrossGame &&
        !e.includedInBase &&
        !e.includes?.length &&
        !e.isFree &&
        !e.isPreorder &&
        e.availability === 'direct' &&
        allTargets.includes(e.id),
    );
    // Choose a real, separately sold DLC with a measurable price effect.
    const partial = single.find(
      (e) =>
        (buildRecommendation(game, 'CN', [base, e.id], allTargets, {}, now).primary?.totalMinor ?? Infinity) <
        (before?.totalMinor ?? 0),
    );
    assert(partial, 'no individually sold add-on with a measurable change for ' + game.appId);
    report.partial = partial.id;
    const cases = [
      ['none', []],
      ['base', [base]],
      ['partial', [base, partial.id]],
    ];
    if (plus) cases.push(['advanced', plus]);
    for (const [label, owned] of cases)
      for (const goal of ['story', 'playable', 'all_dlc']) await check(label, owned, goal);
    if (advanced && game.storeScope.launcherId) {
      await check('full-edition', [], 'custom', plus);
      await check('upgrade', [base], 'custom', plus);
    }
    for (const edition of candidate.filter((o) => o.id !== advanced?.id)) {
      const withEdition = [...new Set([base, ...edition.grants.map((g) => g.entitlementId)])];
      await check('edition/' + edition.id, withEdition, 'all_dlc');
    }
    const passes = game.offers.filter((o) => o.isEditionPreset && o.editionTier === 'expansion');
    if (passes.length > 1)
      await check(
        'two-passes',
        [...new Set([base, ...passes.slice(0, 2).flatMap((o) => o.grants.map((g) => g.entitlementId))])],
        'all_dlc',
      );
    for (const e of game.entitlements.filter((e) => e.category === 'season_pass' && e.includes?.length))
      await check('pass-only/' + e.appId, [base, e.id], 'playable');
    for (const soundtrack of game.entitlements.filter((e) => e.playability === 'standalone')) {
      const claim = await check('soundtrack-only', [], 'custom', [soundtrack.id]);
      assert(
        claim?.steps.every((o) => !o.added.includes(base)),
        'soundtrack requires no parent',
      );
    }
    for (const set of game.offers.filter((o) => o.prices.CN.completeItems?.some((g) => g.isBundleIncludedZero))) {
      const eligible = [
        ...new Set([
          base,
          ...set.prices.CN.completeItems.filter((g) => g.priceMinor > 0).flatMap((g) => g.entitlementIds),
        ]),
      ];
      const verified = await check('only-bonus-left/' + set.id, eligible, 'all_dlc');
      assert(
        verified?.steps.every((o) => o.id !== set.id),
        'cannot claim a zero tail',
      );
    }
    const other = game.entitlements.find((e) => e.isCrossGame);
    if (other) await check('other-game', [base, other.id], 'all_dlc');
    const restricted = game.offers.find(
      (o) => o.offerKind === 'together' && o.grants.some((x) => x.entitlementId !== base),
    );
    if (restricted) {
      const first = restricted.grants.find((x) => x.entitlementId !== base).entitlementId;
      const test = await check('together-blocked', [base, first], 'all_dlc');
      assert(!test?.steps.some((s) => s.id === restricted.id), 'together repeat');
    }
    const all = report.scenarios.filter((s) => s.goal === 'all_dlc');
    console.log(
      game.appId,
      report.scenarios.length,
      'verified',
      report.partial,
      report.premium ?? '-',
      all.slice(0, 4).map((s) => s.total),
    );
    out.push(report);
  }
}
const totals = {
  games: roots.length,
  works: out.length,
  checked,
  discrepancies,
  replayedAlternatives: out.flatMap((r) => r.scenarios).reduce((n, s) => n + s.replayedAlternatives, 0),
};
fs.writeFileSync(output + '/plans.json', JSON.stringify({ totals, results: out }, null, 2));
console.log(totals);
assert.equal(discrepancies, 0);
