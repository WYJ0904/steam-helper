// Independent checkout oracle. No imports of application logic. HiGHS is
// local to the evidence folder. No dependency is shipped with the Worker.
// Install once: npm install --prefix scripts/snapshots/v21/oracle --ignore-scripts highs@1.16.1
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let highs;
export function closeRights(game, initial) {
  const result = new Set(initial);
  for (const key of result) {
    for (const child of game.entitlements.find((e) => e.id === key)?.includes ?? []) result.add(child);
  }
  return [...result];
}
export function expectedTargets(game, goal) {
  const targets = new Set([game.baseEntitlementId]);
  const wanted = (c) =>
    c === 'base' ||
    c === 'story' ||
    (goal === 'playable' ? c === 'gameplay' || c === 'season_pass' : goal === 'all_dlc' && c !== 'unknown');
  const add = (e) => {
    if (
      !e ||
      e.isCrossGame ||
      (e.playability === 'unverified' && goal !== 'all_dlc') ||
      e.isBundleBonus ||
      (e.isPreorder && goal !== 'all_dlc') ||
      e.includedInBase ||
      ['timed', 'unavailable', 'upcoming'].includes(e.availability)
    )
      return;
    if (e.category === 'season_pass' && e.includes?.length) {
      for (const k of e.includes) add(game.entitlements.find((x) => x.id === k));
    } else if (wanted(e.category)) {
      if (goal === 'playable' && e.hasDistinctLicense) for (const child of e.includes) targets.add(child);
      else targets.add(e.id);
    }
  };
  for (const e of game.entitlements) if (!e.isPlayableComponent) add(e);
  return [...targets].sort();
}
export function eligibleOffers(game, initial, now) {
  const owned = new Set(closeRights(game, initial));
  const free = new Set(game.entitlements.filter((e) => e.isFree).map((e) => e.id));
  const out = [];
  for (const o of game.offers) {
    const s = o.prices.CN;
    if (
      !s?.purchasable ||
      s.region !== 'CN' ||
      s.currency !== 'CNY' ||
      !(now < Date.parse(s.validUntil)) ||
      (s.promoEndsAt && !(now < Date.parse(s.promoEndsAt)))
    )
      continue;
    const price = s.priceMinor;
    if (
      !Number.isSafeInteger(price) ||
      price < 0 ||
      o.contentsIncomplete ||
      o.purchaseEligibility === 'unverified'
    )
      continue;
    const raw = o.grants.map((g) => g.entitlementId);
    const entries = closeRights(game, raw);
    if (!entries.length || entries.every((k) => owned.has(k)) || owned.has(o.blockedBy)) continue;
    if (o.offerKind === 'together' && raw.some((k) => owned.has(k))) continue;
    const dynamic = o.offerKind === 'complete';
    if (dynamic && (!s.completeItems?.length || s.completeItems.reduce((a, b) => a + b.priceMinor, 0) !== price))
      continue;
    if (!price && !entries.every((k) => free.has(k))) continue;
    const groups = (s.completeItems ?? []).map((x) => ({ amount: x.priceMinor, ids: x.entitlementIds }));
    out.push({
      id: o.id,
      raw,
      entries,
      price,
      groups,
      requires: o.requires,
      blockedBy: o.blockedBy,
      together: o.offerKind === 'together',
      dynamic,
    });
  }
  return { out, owned, free };
}
// Verify the actual ordered checkout even when the minimum can be certified
// by a relaxed problem. Never compare totals without replaying the line items.
export function replayPlan(game, initial, targets, plan, now) {
  const { out, owned, free } = eligibleOffers(game, initial, now);
  let total = 0;
  const history = [];
  const seen = new Set();
  const lines = plan?.offers ?? [];
  for (const [i, info] of lines.entries()) {
    const id = info.offer.id;
    const o = out.find((q) => q.id === id);
    assert(o, 'not eligible ' + id);
    assert(!seen.has(id), 'repeat purchase ' + id);
    seen.add(id);
    assert(
      o.requires.every((k) => owned.has(k)),
      'unmet prerequisite ' + id,
    );
    assert(!owned.has(o.blockedBy), 'blocked after earlier step ' + id);
    if (o.together) assert(!o.raw.some((k) => owned.has(k)), 'already owns part of together ' + id);
    const added = o.raw.filter((k) => !owned.has(k));
    assert(added.length, 'no new license ' + id);
    const amount = o.dynamic
      ? o.groups.filter((g) => g.ids.some((k) => !owned.has(k))).reduce((a, b) => a + b.amount, 0)
      : o.price;
    assert(amount > 0 || added.every((k) => free.has(k)), 'invalid zero ' + id);
    assert.equal(amount, info.priceMinor, 'line price ' + id + ' #' + i);
    total += amount;
    for (const k of o.entries) owned.add(k);
    history.push({ id, amount, added });
  }
  assert.deepEqual(
    targets.filter((k) => !owned.has(k)),
    [],
    'unfulfilled target ' + game.appId,
  );
  assert.equal(plan?.totalMinor ?? 0, total, 'total mismatch');
  return { total, history };
}

// An assignment variable a[i,k] says that purchase i is the *first* to
// provide entitlement k. A paid bundle line is present iff at least one of
// its licenses is new. A continuous position variable orders the selected
// purchases, including prerequisites, without enumerating their permutations.
export async function minimum(game, initial, targets, now) {
  const { out, owned, free } = eligibleOffers(game, initial, now);
  const missing = targets.filter((id) => !owned.has(id));
  if (!missing.length) return { cost: 0, certificate: 'already-owned' };
  if (!highs) highs = await require('./snapshots/v21/oracle/node_modules/highs')();
  const sources = new Map();
  const constraints = [],
    bounds = [],
    binary = new Set(),
    objective = [];
  const term = (n, x) => (n < 0 ? '- ' : '+ ') + Math.abs(n) + ' ' + x;
  const sum = (xs) => xs.map((x) => '+ ' + x).join(' ');
  const variable = (name) => {
    binary.add(name);
    return name;
  };
  const add = (expr) => constraints.push(' c' + constraints.length + ': ' + expr);
  const M = out.length + 2;
  const rows = out.map((o, i) => {
    const x = variable('x' + i);
    const t = 't' + i;
    bounds.push(' 0 <= ' + t + ' <= ' + out.length);
    const assigns = new Map();
    for (const k of o.entries) {
      if (owned.has(k)) continue;
      const a = variable('a' + i + '_' + assigns.size);
      assigns.set(k, a);
      add(a + ' - ' + x + ' <= 0');
      if ((o.together && o.raw.includes(k)) || k === o.blockedBy) add(a + ' - ' + x + ' = 0');
      const list = sources.get(k) ?? [];
      list.push({ a, t, x });
      sources.set(k, list);
    }
    const assigned = (ids) => [...new Set(ids.map((k) => assigns.get(k)).filter(Boolean))];
    const fresh = assigned(o.raw);
    if (!fresh.length) add(x + ' = 0');
    else add(sum(fresh) + ' - ' + x + ' >= 0');
    if (!o.dynamic) {
      if (o.price) objective.push(term(o.price, x));
    } else {
      const paid = [];
      for (const [j, g] of o.groups.entries()) {
        const members = assigned(g.ids);
        if (!g.amount || !members.length) continue;
        const z = variable('z' + i + '_' + j);
        paid.push(z);
        for (const a of members) add(z + ' - ' + a + ' >= 0');
        add(sum(members) + ' - ' + z + ' >= 0');
        objective.push(term(g.amount, z));
      }
      for (const k of o.raw) if (!free.has(k) && assigns.has(k)) add(sum(paid) + ' - ' + assigns.get(k) + ' >= 0');
    }
    return { ...o, x, t, assigns };
  });
  for (const k of missing) if (!sources.has(k)) return { cost: null, certificate: 'unreachable' };
  for (const [k, list] of sources) {
    const coverage = sum(list.map((v) => v.a));
    add(coverage + (missing.includes(k) ? ' = 1' : ' <= 1'));
  }
  for (const o of rows) {
    for (const k of new Set([...o.entries, ...o.requires])) {
      if (owned.has(k)) continue;
      const options = sources.get(k) ?? [];
      if (!options.length) {
        add(o.x + ' = 0');
        continue;
      }
      add(sum(options.map((s) => s.a)) + ' - ' + o.x + ' >= 0');
      for (const s of options) {
        if (s.x === o.x && !o.requires.includes(k)) continue;
        if (s.x === o.x) {
          add(o.x + ' = 0');
          continue;
        }
        add(o.t + ' - ' + s.t + ' ' + term(-M, o.x) + ' ' + term(-M, s.a) + ' >= ' + (1 - 2 * M));
      }
    }
  }
  if (!rows.length) return { cost: null, certificate: 'no-eligible-offer' };
  const model = [
    'Minimize',
    ' obj: ' + (objective.join(' ') || '0 x0'),
    'Subject To',
    ...constraints,
    'Bounds',
    ...bounds,
    'Binary',
    ' ' + [...binary].join(' '),
    'End',
    '',
  ].join('\n');
  const solution = highs.solve(model, { output_flag: false, mip_rel_gap: 0, mip_abs_gap: 0, time_limit: 20 });
  if (solution.Status === 'Infeasible') return { cost: null, certificate: 'infeasible' };
  assert.equal(solution.Status, 'Optimal', 'HiGHS failed ' + game.appId);
  const cost = Math.round(solution.ObjectiveValue);
  assert(Math.abs(cost - solution.ObjectiveValue) < 0.001);
  const ordered = rows
    .filter((o) => solution.Columns[o.x].Primal > 0.5)
    .sort((a, b) => solution.Columns[a.t].Primal - solution.Columns[b.t].Primal)
    .map((x) => x.id);
  return { cost, certificate: 'HiGHS optimal', ordered };
}
