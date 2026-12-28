// Exhaustive, plain-set verification on saved public catalog responses.
// Uses the production target selector only. Eligibility, reachability and costs are recomputed here.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

const folder = process.argv[2];
if (!folder) throw Error('Specify the check-live evidence directory');
const files = readdirSync(folder).filter((x) => /^(verified-)?\d+\.json$/.test(x));
const stats = { games: 0, scenarios: 0, priced: 0, owned: 0, unreachable: 0, bounded: 0, states: 0 };
const remaining = [];
for (const name of files) {
  const path = folder + '/' + name;
  const { game, region: market, payload } = JSON.parse(readFileSync(path, 'utf8'));
  assert(game?.appId, 'Missing game ' + name);
  stats.games++;
  const region = market ?? payload.region;
  const currency = { CN: 'CNY', US: 'USD', JP: 'JPY', TW: 'TWD', GB: 'GBP', EU: 'EUR', HK: 'HKD' }[region];
  const now = statSync(path).mtimeMs;
  const ent = new Map(game.entitlements.map((x) => [x.id, x]));
  const expand = (values) => {
    const result = new Set(values),
      work = [...values];
    while (work.length) {
      for (const child of ent.get(work.pop())?.includes ?? []) {
        if (!result.has(child) && ent.has(child)) {
          work.push(child);
          result.add(child);
        }
      }
    }
    return result;
  };
  const offers = [];
  for (const o of game.offers) {
    const p = o.prices[region];
    if (
      !p?.purchasable ||
      p.currency !== currency ||
      p.region !== region ||
      !(Date.parse(p.validUntil) > now) ||
      (p.promoEndsAt && !(Date.parse(p.promoEndsAt) > now)) ||
      !Number.isSafeInteger(p.priceMinor) ||
      p.priceMinor < 0
    )
      continue;
    const ids = expand(o.grants.map((x) => x.entitlementId));
    const parts = o.offerKind === 'complete' ? p.completeItems : null;
    if (o.offerKind === 'complete' && (o.contentsIncomplete || !parts?.length)) continue;
    if (parts)
      assert.equal(
        parts.reduce((s, x) => s + x.priceMinor, 0),
        p.priceMinor,
      );
    offers.push({ o, p, ids, parts });
  }
  function buy(owned, { o, p, ids, parts }) {
    if (o.requires.some((k) => !owned.has(k))) return;
    if (o.offerKind === 'together' && [...ids].some((k) => owned.has(k))) return;
    const added = [...ids].filter((k) => !owned.has(k));
    if (!added.length) return;
    const cost = parts
      ? parts.filter((x) => x.entitlementIds.some((k) => !owned.has(k))).reduce((a, x) => a + x.priceMinor, 0)
      : p.priceMinor;
    if (!cost && !added.every((k) => ent.get(k)?.isFree)) return;
    return { cost, owned: new Set([...owned, ...added]) };
  }
  const base = game.baseEntitlementId;
  const dlc = game.entitlements.find((x) => !x.isCrossGame && x.category === 'story');
  const pass = game.entitlements.filter((x) => !x.isCrossGame && x.category === 'season_pass');
  const preset = game.offers.find((o) => o.isEditionPreset && o.grants.length > 1);
  const states = [[], [base]];
  if (dlc) states.push([base, dlc.id]);
  if (pass.length) states.push([base, ...pass.map((x) => x.id)]);
  if (preset) states.push(preset.grants.map((x) => x.entitlementId));
  // Keep a full enumeration for modest graphs. Bound exploration for giant catalogs.
  const goals = ['story', ...(offers.length <= 13 ? ['playable', 'all_dlc'] : [])];
  for (const ownedIds of states)
    for (const goal of goals) {
      const target = getGoalTargetIds(game, goal, []);
      const covers = (s) => target.every((x) => s.has(x));
      const start = expand(ownedIds);
      const report = buildRecommendation(game, region, ownedIds, target, {}, now);
      const primary = report.primary;
      let actual = 0,
        owned = start;
      if (primary) {
        for (const line of primary.offers) {
          const ref = offers.find((x) => x.o.id === line.offer.id);
          assert(ref, 'Offer not in public price evidence ' + line.offer.id);
          const step = buy(owned, ref);
          assert(step, 'Ineligible or duplicate ' + line.offer.id);
          assert.equal(line.priceMinor, step.cost, name);
          owned = step.owned;
          actual += step.cost;
        }
        assert(covers(owned), name);
        assert.equal(actual, primary.totalMinor, name);
      }
      // Non-negative offers with no target, prerequisite or CTS price effect
      // can only block other options. Keep all price and prerequisite dependencies.
      const relevant = new Set(target);
      for (const item of relevant) {
        for (const ref of offers) {
          if (!ref.ids.has(item)) continue;
          for (const req of ref.o.requires) relevant.add(req);
          if (ref.parts) for (const id of ref.ids) relevant.add(id);
        }
      }
      // An unrelated fixed purchase can only help by reducing later CTS prices.
      // Sum the ENTIRE value of every affected group, even across multiple bundles.
      // If this optimistic bound cannot recover the cost, removing that purchase
      // cannot make the optimal plan costlier. Keep all mixed/zero groups.
      const required = new Set([...target, ...offers.flatMap((x) => x.o.requires)]);
      const groups = offers.flatMap((x) => x.parts ?? []);
      const candidates = offers.filter((ref) => {
        if (![...ref.ids].some((x) => relevant.has(x))) return false;
        if (ref.parts || [...ref.ids].some((x) => required.has(x))) return true;
        const groupsTouched = groups.filter((p) => p.entitlementIds.some((x) => ref.ids.has(x)));
        if (groupsTouched.some((p) => p.priceMinor === 0 || p.entitlementIds.length !== 1)) return true;
        const maxReduction = groupsTouched.reduce((sum, p) => sum + p.priceMinor, 0);
        return maxReduction > ref.p.priceMinor;
      });
      const memo = new Map();
      let limited = false;
      function search(s) {
        if (covers(s)) return 0;
        const key = [...s].sort().join(',');
        if (memo.has(key)) return memo.get(key);
        if (memo.size >= 5000) {
          limited = true;
          return Infinity;
        }
        memo.set(key, Infinity);
        let min = Infinity;
        for (const ref of candidates) {
          const next = buy(s, ref);
          if (next && next.cost < min) min = Math.min(min, next.cost + search(next.owned));
          if (limited) return Infinity;
        }
        memo.set(key, min);
        return min;
      }
      const optimum = search(start);
      stats.states += memo.size;
      if (limited || (primary && !primary.exhaustive)) {
        stats.bounded++;
        remaining.push([game.appId, goal, ownedIds.length]);
        continue;
      }
      assert.equal(primary?.totalMinor ?? Infinity, optimum, name + ' ' + goal + ' ' + ownedIds.join());
      stats.scenarios++;
      if (!primary) stats.unreachable++;
      else if (covers(start)) stats.owned++;
      else stats.priced++;
    }
}
console.log(JSON.stringify({ stats, remaining }));
