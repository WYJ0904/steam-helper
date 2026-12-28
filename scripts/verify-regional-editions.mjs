// Offline only. No AUDIT_WORKER_DIR replays the original three failed/reported
// launcher snapshots. With AUDIT_WORKER_DIR, require both games for every
// supported market. AUDIT_REGIONS=CN,JP can be used for an explicit subset.
// Run after npm run build:solver. All prices are Steam's integer amounts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { selectProduct } from '../dist-qa/solver/catalogSelection.js';
import { evidenceDir } from './large-store-cases.mjs';

const markets = {
  CN: ['CNY', 'cn', /^¥[\d,]+\.\d\d$/],
  US: ['USD', 'us', /^\$[\d,]+\.\d\d$/],
  JP: ['JPY', 'jp', /^¥[\d,]+$/],
  HK: ['HKD', 'hk', /^HK\$[\d,]+\.\d\d$/],
  TW: ['TWD', 'tw', /^NT\$[\d,]+(?:\.00)?$/],
  GB: ['GBP', 'gb', /^£[\d,]+\.\d\d$/],
  EU: ['EUR', 'de', /^[\d.]+,\d\d€$/],
};
const workerDir = process.env.AUDIT_WORKER_DIR;
const full = Object.keys(markets);
const regions =
  process.env.AUDIT_REGIONS?.split(',').map((r) => r.trim().toUpperCase()) ??
  (workerDir ? full : ['CN', 'US', 'JP']);
assert(
  regions.length && new Set(regions).size === regions.length && regions.every((r) => Object.hasOwn(markets, r)),
  'Invalid or repeated AUDIT_REGIONS',
);
const sourcePath = (region, id) => path.join(evidenceDir, 'market-' + region + '-' + id + '.json');
const workerPath = (region, id) =>
  workerDir
    ? path.join(workerDir, region + '-' + id + '.json')
    : path.join(evidenceDir, 'formal-COD-' + region + '.json');
const receiptPath = path.join(evidenceDir, 'release-region-check.json');
const required = workerDir ? [] : [receiptPath];
for (const r of regions) {
  required.push(workerPath(r, 1938090), sourcePath(r, 4435490), sourcePath(r, 'products'));
  if (workerDir) required.push(workerPath(r, 381210), sourcePath(r, 381210), sourcePath(r, 'packs'));
}
const missing = required.filter((file) => !fs.existsSync(file));
if (missing.length) throw Error('Missing regional evidence:\n' + missing.join('\n'));
const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const receipt = workerDir ? null : load(receiptPath);
const app = (id) => 'app/' + id;
const sub = (id) => 'sub/' + id;
const grantIds = (offer) => offer.grants.map((g) => g.entitlementId);
const ordered = (values) => [...values].sort();
const base = app(4435490);
const dbd = app(381210);
const otherWorks = [3606480, 1962663, 4384550, 3595230, 3595270];
const goldPacks = [
  [2526530, 907963, '致狂黑暗', 'Maddening Darkness'],
  [2526540, 907966, '陈年旧伤', 'Old Wounds'],
  [2526550, 907969, '恐怖故事', 'Macabre Tales'],
];
const failures = [];
const portraits = new Map();
const totals = { products: 0, scenarios: 0, switches: 0 };
const once = (entries, predicate, label) => {
  const matches = entries.filter(predicate);
  assert.equal(matches.length, 1, 'expected exactly one ' + label);
  return matches[0];
};
function link(href, region, id) {
  const u = new URL(href);
  assert.equal(u.origin, 'https://store.steampowered.com');
  assert.equal(u.pathname, '/' + id + '/');
  assert.deepEqual(u.searchParams.getAll('cc'), [markets[region][1]]);
}
function cents(label, region) {
  const compact = label.replace(/\s/g, '');
  assert.match(compact, markets[region][2]);
  const raw = Number(compact.replace(/\D/g, ''));
  return region === 'JP' || (region === 'TW' && !compact.includes('.')) ? raw * 100 : raw;
}
function worker(region, id) {
  const data = load(workerPath(region, id));
  assert.equal(data.payload?.status, 'ok');
  assert.equal(data.payload.appid, id);
  assert.equal(data.payload.region, region);
  assert.equal(data.payload.currency, markets[region][0]);
  assert.equal(data.game.appId, id);
  return data.game;
}
function source(region, id, file = 'products') {
  const rows = load(sourcePath(region, file)).response.store_items;
  const item = once(rows, (p) => p.id === id && p.appid === id, 'Store item ' + id);
  assert(item.visible && item.item_type === 0 && item.success === 1);
  if (file === 'packs') {
    assert.equal(item.type, 4);
    assert.equal(item.related_items.parent_appid, 381210);
    return { item };
  }
  const response = load(sourcePath(region, id))[id];
  assert.equal(response?.success, true);
  assert.equal(item.type, 0);
  const details = response.data;
  assert.equal(details.steam_appid, id);
  assert.equal(details.price_overview.currency, markets[region][0]);
  assert.equal(cents(details.price_overview.final_formatted, region), details.price_overview.final);
  return { item, details, copy: details.detailed_description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
// This evidence is read directly from Steam: a package number must match
// the purchase option, its program list and, for editions, appdetails.
function product(region, source, id, expectedApps, edition) {
  const { item, details } = source;
  const option = once(item.purchase_options, (p) => p.packageid === id, 'Store sub ' + id);
  assert(!option.recurrence_info && !option.is_free_license && option.user_can_purchase !== false);
  assert.equal(Boolean(option.is_edition), edition);
  const amount = Number(option.final_price_in_cents);
  assert(Number.isSafeInteger(amount) && amount > 0);
  assert.equal(cents(option.formatted_final_price, region), amount);
  const member = once(item.included_items.included_packages, (p) => p.id === id, 'package ' + id);
  assert(member.item_type === 1 && member.success === 1);
  assert.deepEqual(member.included_appids ?? [], expectedApps, 'package rights ' + id);
  if (details) {
    assert.equal(option.package_group, 'default');
    const group = once(details.package_groups, (p) => p.name === 'default', 'default sale group');
    const line = once(group.subs, (p) => p.packageid === id, 'appdetails sub ' + id);
    assert.equal(line.price_in_cents_with_discount, amount);
  }
  return { id: sub(id), amount, name: option.purchase_option_name };
}
function offer(game, region, sku, tier, rights, requires = [], blockedBy) {
  const o = once(game.offers, (p) => p.id === sku.id, 'Worker ' + sku.id);
  assert.equal(o.entityKind, 'sub');
  assert.equal(o.steamId, Number(sku.id.slice(4)));
  assert.equal(o.editionTier, tier, region + ' ' + sku.id + ' tier');
  assert.equal(o.offerKind, 'fixed');
  assert.deepEqual(ordered(grantIds(o)), ordered(rights));
  assert.deepEqual(o.requires, requires);
  assert.equal(o.blockedBy, blockedBy);
  assert.equal(o.purchaseEligibility, requires.length ? 'verified_required' : 'verified_none');
  if (tier === 'base' || tier === 'deluxe') assert(o.isEditionPreset);
  assert(!o.contentsIncomplete);
  const q = o.prices[region];
  assert.equal(q.region, region);
  assert.equal(q.currency, markets[region][0]);
  assert.equal(q.priceMinor, sku.amount);
  const at = Date.parse(game.catalogVerifiedAt);
  assert(q.purchasable && Date.parse(q.validUntil) > at && (!q.promoEndsAt || Date.parse(q.promoEndsAt) > at));
  link(o.storeUrl, region, sku.id);
  totals.products++;
  return o;
}
// Independent candidates are the explicitly priced Store options for
// this goal. Check the ordered payments, not just their sum.
const sum = (products) => products.reduce((n, p) => n + p.amount, 0);
function checkPlan(game, region, owned, target, candidates) {
  const result = buildRecommendation(game, region, owned, target, {}, Date.parse(game.catalogVerifiedAt));
  const expected = Math.min(...candidates.map(sum));
  const p = result.primary;
  assert(p?.exhaustive && !p.usesManualQuote, 'no exhaustive public plan');
  assert.equal(p.currency, markets[region][0]);
  assert.equal(p.totalMinor, expected, region + ' ' + game.appId + ' expected checkout');
  assert.equal(result.alreadySatisfied, expected === 0);
  const ids = p.offers.map((x) => x.offer.id);
  const match = candidates.find(
    (lines) =>
      sum(lines) === expected &&
      lines.length === ids.length &&
      ordered(lines.map((x) => x.id)).every((id, i) => id === ordered(ids)[i]),
  );
  assert(match, 'unexpected purchase sequence ' + ids.join(' / '));
  if (match.length > 1 && !owned.includes(game.baseEntitlementId)) assert.equal(ids[0], match[0].id);
  for (const line of p.offers) {
    const q = match.find((x) => x.id === line.offer.id);
    assert.equal(line.priceMinor, q.amount);
    assert.equal(line.currency, markets[region][0]);
    link(line.offer.storeUrl, region, q.id);
  }
  totals.scenarios++;
  return expected;
}
function own(game, preset) {
  return selectProduct(game, { ownedIds: [], goal: 'custom', customTargetIds: [] }, preset).ownedIds;
}
function checkLauncher(region) {
  const root = worker(region, 1938090);
  const titles = root.storeScope.titles;
  const works = [4435490, ...otherWorks];
  assert.deepEqual(ordered(titles.map((t) => t.appId)), ordered(works));
  assert.equal(root.offers.length, 0);
  for (const title of titles) {
    const baseId = app(title.appId);
    assert.equal(title.baseEntitlementId, baseId);
    link(title.storeUrl, region, baseId);
    const others = [1938090, ...works.filter((id) => id !== title.appId)].map(app);
    assert(!title.offers.some((o) => grantIds(o).some((k) => others.includes(k))), 'cross-title license');
    for (const goal of ['story', 'playable']) assert.deepEqual(getGoalTargetIds(title, goal, []), [baseId]);
    const isolated = buildRecommendation(title, region, others, [baseId], {}, Date.parse(title.catalogVerifiedAt));
    assert(!isolated.alreadySatisfied && isolated.primary, 'a different work granted this game');
    assert.equal(isolated.primary.totalMinor === 0, title.appId === 1962663, 'only Warzone is free');
  }
  const game = titles.find((t) => t.appId === 4435490);
  const raw = source(region, 4435490);
  // Published license schedules. The Japanese retail SKUs are distinct,
  // even though the upgrade and its resulting bonus entitlement are shared.
  const standard = product(region, raw, region === 'JP' ? 1743484 : 1743482, [4435490], true);
  const vault = product(region, raw, region === 'JP' ? 1641555 : 1641553, [4435490], true);
  const upgrade = product(region, raw, 1743485, [], false);
  assert.equal(raw.details.price_overview.final, standard.amount);
  assert.match(raw.copy, /金库版包含.{0,150}现代战争.{0,200}黑色组织.{0,18}赛季/);
  assert.match(vault.name, /金库版$/);
  assert.match(upgrade.name, /金库版升级$/);
  if (receipt) {
    const order = once(receipt, (row) => row.region === region, 'original receipt ' + region);
    assert.equal(order.observed.currency, markets[region][0]);
    assert.equal(order.observed.final, standard.amount);
    for (const sku of [standard, vault, upgrade]) {
      assert.equal(once(order.options, ([key]) => sub(key) === sku.id, sku.id)[1], sku.amount);
    }
  }
  const basic = offer(game, region, standard, 'base', [base]);
  assert.equal(game.offers.filter((o) => o.editionTier === 'base').length, 1, 'multiple standard versions');
  const perks = game.offers.find((o) => o.id === vault.id)?.grants.filter((x) => x.entitlementId !== base) ?? [];
  assert.equal(perks.length, 1, 'missing Vault rights');
  const reward = perks[0].entitlementId;
  assert(!reward.startsWith('app/'), 'the bonus must not be a different game');
  const target = [base, reward];
  const premium = offer(game, region, vault, 'deluxe', target, [], base);
  offer(game, region, upgrade, 'upgrade', [reward], [base]);
  assert(!game.storeScope.otherOffers.some((o) => o.id === upgrade.id), 'upgrade excluded from checkout');
  const owned = own(game, premium);
  assert.deepEqual(ordered(owned), ordered(target));
  const full = [[vault], [standard, upgrade]];
  checkPlan(game, region, [], [base], [[standard]]);
  checkPlan(game, region, ['app/1938090', ...otherWorks.map(app)], target, full);
  const price = checkPlan(game, region, [], target, full);
  checkPlan(game, region, [], [reward], full);
  checkPlan(game, region, own(game, basic), target, [[upgrade]]);
  checkPlan(game, region, [base], [reward], [[upgrade]]);
  checkPlan(game, region, owned, target, [[]]);
  portraits.set(region, { game, target, owned, upgrade });
  console.log('MW4', region, markets[region][0], {
    standard: standard.amount,
    vault: vault.amount,
    upgrade: upgrade.amount,
    newBuyer: price,
  });
}

function checkGold(region) {
  const game = worker(region, 381210);
  link(game.storeUrl, region, dbd);
  const raw = source(region, 381210);
  const standard = product(region, raw, 71374, [381210], true);
  const gold = product(region, raw, 1100714, [381210], true);
  assert.equal(raw.details.price_overview.final, standard.amount);
  const edition = raw.copy.match(/黄金版还包括三个DLC组合包.{0,90}/)?.[0];
  assert(edition, 'missing official Gold statement');
  const rights = goldPacks.map(([key]) => app(key));
  const pieces = goldPacks.map(([key, sku, cn, en]) => {
    const pack = source(region, key, 'packs');
    assert(edition.includes(cn) && pack.item.name.includes(en) && raw.details.dlc.includes(key));
    const item = product(region, pack, sku, [key], false);
    offer(game, region, item, 'dlc', [app(key)], [dbd]);
    return item;
  });
  const target = [dbd, ...rights];
  const basic = offer(game, region, standard, 'base', [dbd]);
  const premium = offer(game, region, gold, 'deluxe', target, [], dbd);
  assert(!game.offers.some((o) => o.id === 'sub/198307'), 'commercial license offered for consumers');
  const owned = own(game, premium);
  assert.deepEqual(ordered(owned), ordered(target));
  checkPlan(game, region, [], [dbd], [[standard]]);
  const price = checkPlan(game, region, [], target, [[gold], [standard, ...pieces]]);
  checkPlan(game, region, own(game, basic), target, [pieces]);
  for (const k of rights) checkPlan(game, region, [dbd, k], target, [pieces.filter((_, i) => rights[i] !== k)]);
  checkPlan(game, region, owned, target, [[]]);
  console.log('DBD', region, markets[region][0], {
    standard: standard.amount,
    gold: gold.amount,
    packs: pieces.map((p) => p.amount),
    newBuyer: price,
  });
}

function run(label, check) {
  try {
    check();
  } catch (error) {
    failures.push(label);
    console.error('FAIL', label, error.message);
  }
}

for (const region of regions) {
  run('MW4 ' + region, () => checkLauncher(region));
  if (workerDir) run('DBD ' + region, () => checkGold(region));
}
for (const [from, previous] of portraits) {
  for (const [to, next] of portraits) {
    if (from === to) continue;
    run(from + ' -> ' + to, () => {
      checkPlan(next.game, to, previous.owned, next.target, [[]]);
      checkPlan(next.game, to, [base], previous.target, [[next.upgrade]]);
      totals.switches++;
    });
  }
}
console.log(JSON.stringify({ source: workerDir ?? 'formal-COD', regions, ...totals, failures }));
assert.equal(failures.length, 0, failures.join(', '));
assert.equal(totals.switches, regions.length * (regions.length - 1));
if(workerDir&&regions.length===full.length){
  fs.writeFileSync(path.join(workerDir,'verification.json'),JSON.stringify({regions,...totals,failures},null,2));
}
