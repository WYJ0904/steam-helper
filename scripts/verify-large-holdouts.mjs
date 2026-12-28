// Repeatable holdouts from the captured, same-market Worker responses.
// Compare plans without making further network calls or changing live prices.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadResponse, roots, evidenceDir } from './large-store-cases.mjs';
import { expectedTargets, minimum, replayPlan } from './large-store-oracle.mjs';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
const dest = process.env.AUDIT_RESULT_DIR ?? evidenceDir;
const rows = [],
  issues = [];
const contexts = roots.flatMap((id) => {
  const root = loadResponse(id);
  return root.storeScope.titles ?? [root];
});
for (const [index, initialSeed] of [8429315, 732581].entries()) {
  let seed = initialSeed;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const g of contexts) {
    const now = Date.parse(g.catalogVerifiedAt);
    const base = g.baseEntitlementId;
    const available = g.entitlements.filter(
      (e) =>
        !!e.appId &&
        !e.isCrossGame &&
        e.id !== base &&
        !e.isUnlisted &&
        !e.includedInBase &&
        !e.isBundleBonus &&
        ['direct', 'included'].includes(e.availability),
    );
    for (const fraction of [0.18, 0.67]) {
      let owned = [base, ...available.filter(() => random() < fraction).map((e) => e.id)];
      if (index === 1) {
        // Use an additional whole edition in this round, preserving individual purchases.
        const packs = g.offers.filter((o) => o.isEditionPreset && o.grants.length > 1);
        const edition = packs[Math.floor(random() * packs.length)];
        if (edition) owned.push(...edition.grants.map((x) => x.entitlementId));
      }
      owned = [...new Set(owned)].sort();
      for (const goal of ['story', 'playable', 'all_dlc']) {
        try {
          const expected = expectedTargets(g, goal);
          assert.deepEqual(getGoalTargetIds(g, goal, []).sort(), expected);
          const r = buildRecommendation(g, 'CN', owned, expected, {}, now);
          const oracle = await minimum(g, owned, expected, now);
          assert.notEqual(oracle.cost, null, 'infeasible target');
          const outcome = replayPlan(g, owned, expected, r.primary, now);
          assert.equal(oracle.cost, outcome.total, 'MIP cost mismatch');
          assert(r.primary?.exhaustive, 'truncated');
          rows.push({
            seed: initialSeed,
            game: g.appId,
            fraction,
            goal,
            owned,
            total: outcome.total,
            expected: oracle.cost,
            steps: outcome.history.map((x) => x.id),
          });
        } catch (e) {
          const message = e.message.slice(0, 250);
          issues.push({ seed: initialSeed, game: g.appId, fraction, owned, goal, message });
          console.error(g.appId, goal, fraction, message);
        }
      }
    }
  }
  console.log(
    'Sample',
    index + 1,
    'matched',
    rows.filter((s) => s.seed === initialSeed).length,
    'issues',
    issues.filter((s) => s.seed === initialSeed).length,
  );
}
fs.writeFileSync(dest + '/additional.json', JSON.stringify({ rows, issues }, null, 2));
assert.deepEqual(issues, []);
assert.equal(rows.length, 2 * 2 * contexts.length * 3);
