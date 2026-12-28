// Pure replay of captured regional Steam observations. No network and no fake products.
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { parseBrowseItem, readOptionPrice, checkBundleEvidence } from '../dist-qa/lib/storeBrowse.js';
import { buildDynamicGameRecord } from '../dist-qa/lib/steamParser.js';
import { getGoalTargetIds, buildRecommendation } from '../dist-qa/solver/recommend.js';
import { resolveEffectiveOwned } from '../dist-qa/solver/ownership.js';
const dir = 'scripts/snapshots/v2/';
const ids = JSON.parse(readFileSync('scripts/audit-sample.json'));
const files = new Map(
  readdirSync(dir)
    .filter((f) => /^[A-Z]{2}-\d+.json$/.test(f))
    .map((f) => [Number(f.slice(3, -5)), f]),
);
const verify = (k) => {
  const f = dir + 'verify/' + k + '.gz';
  return existsSync(f) ? JSON.parse(gunzipSync(readFileSync(f))).data : undefined;
};
const from = Number(process.argv[2] || 0),
  to = Number(process.argv[3] || 1000);
const stats = {},
  notes = [],
  publishers = new Set(),
  decades = {};
const count = (k) => (stats[k] = (stats[k] || 0) + 1);
for (const id of ids.slice(from, to)) {
  const { item, observedAt, region } = JSON.parse(readFileSync(dir + files.get(id)));
  assert.equal(item.id, id);
  count('responses');
  const ref = parseBrowseItem(item, id, region);
  if (!ref) {
    count(item.visible ? 'unsupportedType' : 'hidden');
    continue;
  }
  count('games');
  for (const p of item.basic_info?.publishers ?? []) if (p.name) publishers.add(p.name);
  const year = item.release?.steam_release_date;
  if (year) {
    const decade = Math.floor(new Date(year * 1000).getUTCFullYear() / 10) * 10;
    decades[decade] = (decades[decade] || 0) + 1;
  }
  if (item.release?.is_coming_soon) count('upcoming');
  if (ref.freeBase) {
    assert(!item.release?.is_coming_soon);
    count('freeBase');
  }
  if (ref.children.length > 10) count('over10Children');
  for (const o of item.purchase_options ?? []) {
    if (o.recurrence_info) count('subscription');
    if (Number(o.final_price_in_cents) > 0) {
      count('positive');
      const amount = readOptionPrice(o, region);
      if (amount !== Number(o.final_price_in_cents))
        notes.push([id, 'price validation failed', region, o.formatted_final_price]);
    }
    if (o.bundleid) count(o.must_purchase_as_set ? 'together' : 'complete');
  }
  const bundles = [],
    gaps = [];
  for (const option of ref.bundles) {
    const html = verify('bundle-' + option.id);
    if (region !== 'CN' || typeof html !== 'string') continue;
    const raw = html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
    if (!raw) continue;
    const bundleData = JSON.parse(raw.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
    const title = item.purchase_options.find((x) => x.bundleid === option.id).purchase_option_name;
    const result = checkBundleEvidence({ id: option.id, title, bundleData }, option, region);
    if (result.gap) gaps.push(result.gap);
    if (result.bundle) bundles.push(result.bundle);
    else notes.push([id, option.id, 'conflict']);
  }
  if (bundles.length < ref.bundles.length) gaps.push('HTML not captured');
  const raw = region === 'CN' ? verify('app-' + id)?.[id]?.data : null;
  const game = buildDynamicGameRecord({
    appId: id,
    name: ref.name,
    region,
    headerImage: '',
    nowIso: new Date(observedAt).toISOString(),
    packages: ref.packages,
    bundles,
    itemAppMeta: ref.members,
    evidenceGaps: gaps,
    isFreeApp: ref.freeBase,
    freeBaseVerified: ref.freeBase,
    loadedDlcs: ref.children,
    allDlcIds: [...new Set([...(raw?.dlc ?? []), ...ref.children.map((d) => d.appid)])],
  });
  for (const e of game.entitlements) {
    const origin = ref.members[e.appId];
    if (origin?.parentAppId && origin.parentAppId !== id && !e.isCrossGame)
      notes.push([id, 'foreign child', e.appId]);
  }
  for (const o of game.offers) {
    if (o.entityKind === 'sub' && ref.excluded.has(o.steamId)) notes.push([id, 'excluded package', o.id]);
    if (o.editionTier === 'partial') assert(!o.grants.some((g) => g.entitlementId === game.baseEntitlementId));
    if (o.entityKind === 'bundle') {
      const source = ref.bundles.find((b) => b.id === o.steamId);
      assert.equal(o.offerKind, source.together ? 'together' : 'complete');
      if (o.prices[region].priceMinor !== source.priceMinor)
        notes.push([id, 'bundle amount withheld', o.steamId, source.priceMinor]);
      else count('pricedBundleReplays');
    }
    if (o.entityKind === 'sub') {
      const p = ref.packages.find((p) => p.id === o.steamId);
      if (!p) continue;
      if (p.priceMinor !== null && o.prices[region]?.priceMinor !== p.priceMinor)
        notes.push([id, 'package price', o.steamId]);
      if (p.priceMinor !== null) count('pricedPackageReplays');
      for (const g of o.grants) {
        if (!g.entitlementId.startsWith('app/') || g.evidence.sourceLabel.includes('待人工核验')) continue;
        if (!p.apps.some((a) => g.entitlementId === 'app/' + a.id))
          notes.push([id, 'unexpected membership', o.id, g.entitlementId]);
      }
    }
  }
  const base = game.baseEntitlementId;
  const preset = game.offers.find((o) => o.editionTier === 'deluxe')?.grants.map((g) => g.entitlementId);
  const passes = game.entitlements.filter((e) => e.category === 'season_pass' && !e.isCrossGame).map((e) => e.id);
  const partial = game.entitlements
    .filter((e) => e.category !== 'base' && !e.isCrossGame)
    .slice(0, 2)
    .map((e) => e.id);
  for (const owned of [
    [],
    [base],
    ...(preset ? [preset] : []),
    ...(passes.length ? [[base, ...passes]] : []),
    ...(partial.length ? [[base, ...partial]] : []),
  ]) {
    for (const goal of ['story', 'playable', 'all_dlc']) {
      const target = getGoalTargetIds(game, goal, []);
      const r = buildRecommendation(game, region, owned, target, {}, observedAt);
      count('plansChecked');
      const plan = r.primary;
      if (!plan) {
        count('insufficient');
        continue;
      }
      if (!plan.exhaustive) count('bounded');
      if (plan.totalMinor !== plan.offers.reduce((v, l) => v + l.priceMinor, 0)) notes.push([id, 'step cost']);
      let current = new Set(resolveEffectiveOwned(game, owned).effectiveIds);
      for (const { offer } of plan.offers) {
        if (!offer.requires.every((x) => current.has(x))) notes.push([id, 'missing requirement', offer.id]);
        if (offer.offerKind === 'together' && offer.grants.some((g) => current.has(g.entitlementId)))
          notes.push([id, 'blocked together']);
        if (!offer.grants.some((g) => !current.has(g.entitlementId))) notes.push([id, 'rebuy', offer.id]);
        current = new Set(
          resolveEffectiveOwned(game, [...current, ...offer.grants.map((g) => g.entitlementId)]).effectiveIds,
        );
      }
      if (!target.every((x) => current.has(x))) notes.push([id, 'coverage']);
      if (game.dataTrust === 'partial' && plan.isOptimalLabel.includes('最低')) notes.push([id, 'overclaim']);
      count('plansReturned');
    }
  }
}
console.log({
  from,
  to,
  publishers: publishers.size,
  decades,
  stats,
  notes: notes.length,
  first: notes.slice(0, 12),
});
writeFileSync(
  dir + 'replay-' + from + '-' + to + '.json',
  JSON.stringify({ stats, decades, publishers: publishers.size, notes }, null, 2),
);
if (notes.length) process.exitCode = 1;
