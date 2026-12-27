import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { solve, solveDetailed } from '../dist-qa/solver/solve.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { parseSteamInput, buildSteamSearchUrl, isSafeSteamStoreUrl } from '../dist-qa/lib/steamUrl.js';
import { formatMoney, parseUserPriceToMinor } from '../dist-qa/lib/format.js';
import { buildShareUrl, parseShareParams } from '../dist-qa/lib/share.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadGame(appId) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, 'src', 'data', 'games', `${appId}.json`), 'utf8'));
}

const VALID_NOW = Date.parse('2026-12-27T00:30:00Z');
const AFTER_PROMO = Date.parse('2027-01-05T00:00:00Z');
const AFTER_EXPIRY = Date.parse('2027-02-01T00:00:00Z');

test('RE4 (2050650) unowned + story -> recommends Gold Edition (¥74.40) over Base+DLC (¥99.50)', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'CN', [], target, {}, VALID_NOW);
  assert.ok(report.primary, 'should find primary plan');
  assert.equal(report.primary.totalMinor, 7440);
  assert.deepEqual(report.primary.offerIds, ['sub/994065']);
  assert.ok(report.alternatives.length >= 1, 'should provide alternative plan');
  assert.equal(report.alternatives[0].totalMinor, 9950);
});

test('RE4 (2050650) owns base + story -> recommends Separate Ways (¥50.00), NOT Extra DLC Pack', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'CN', ['app/2050650'], target, {}, VALID_NOW);
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 5000);
  assert.deepEqual(report.primary.offerIds, ['sub/931349']);
  assert.ok(!report.primary.offerIds.includes('bundle/31394'));
});

test('RE4 (2050650) owns Gold Edition preset items + story -> already satisfied (无需再买)', () => {
  const re4 = loadGame(2050650);
  const gold = re4.offers.find((o) => o.id === 'sub/994065');
  const owned = gold.grants.map((g) => g.entitlementId);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'CN', owned, target, {}, VALID_NOW);
  assert.equal(report.alreadySatisfied, true);
  assert.equal(report.primary?.totalMinor, 0);
  assert.deepEqual(report.primary?.offerIds, []);
});

test('RE4 (2050650) owns base + playable -> Gold Edition (¥74.40) + free Mercenaries beats Extra DLC Pack + Separate Ways', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'playable', []);
  const report = buildRecommendation(re4, 'CN', ['app/2050650'], target, {}, VALID_NOW);
  assert.ok(report.primary);
  // Gold Edition ¥74.40 + Mercenaries ¥0 = ¥74.40 vs Extra DLC (missing playable items ¥11.70+¥5.85+¥5.85) + Separate Ways ¥50 = ¥73.40?
  // WAIT: let's check math! Separate Ways (5000) + Treasure Map (1170) + Sentinel Nine (585) + Skull Shaker (585) = 7340?
  // NO! bundle/31394 only charges ¥11.70+¥5.85+¥5.85 if you buy those 3 in Complete bundle — wait, Complete bundle includes ALL 9 items so you buy all 9 (7838)!
  // Buying individual items: 5000 + 1500 + 750 + 750 = 8000 (¥80.00)! So Gold Edition (¥74.40) + free Mercenaries IS cheaper!
  assert.equal(report.primary.totalMinor, 7440);
  assert.ok(report.primary.offerIds.includes('sub/994065'));
  assert.ok(report.primary.offerIds.includes('sub/free-2109315'));
});

test('RE Village (1196590) owns base + story -> identifies Winters Expansion (¥49.00)', () => {
  const re8 = loadGame(1196590);
  const target = getGoalTargetIds(re8, 'story', []);
  const report = buildRecommendation(re8, 'CN', ['app/1196590'], target, {}, VALID_NOW);
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 4900);
  assert.deepEqual(report.primary.offerIds, ['sub/764681']);
});

test('RE Village (1196590) unowned + playable -> Gold Edition (¥74.40) beats Base+Winters+Trauma', () => {
  const re8 = loadGame(1196590);
  const target = getGoalTargetIds(re8, 'playable', []);
  const report = buildRecommendation(re8, 'CN', [], target, {}, VALID_NOW);
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 7440);
  assert.deepEqual(report.primary.offerIds, ['sub/1246748']);
});

test('Cyberpunk 2077 (1091500) unowned + story -> Ultimate Edition together bundle (¥164.50)', () => {
  const cp = loadGame(1091500);
  const target = getGoalTargetIds(cp, 'story', []);
  const report = buildRecommendation(cp, 'CN', [], target, {}, VALID_NOW);
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 16450);
  assert.deepEqual(report.primary.offerIds, ['bundle/32470']);
});

test('Cyberpunk 2077 (1091500) owns base + story -> blocks Ultimate Edition together bundle, recommends DLC (¥89.40)', () => {
  const cp = loadGame(1091500);
  const target = getGoalTargetIds(cp, 'story', []);
  const report = buildRecommendation(cp, 'CN', ['app/1091500'], target, {}, VALID_NOW);
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 8940);
  assert.deepEqual(report.primary.offerIds, ['sub/938169']);
  assert.ok(report.warnings.some((w) => w.reason === 'blocked_together'));
});

test('Shadow of the Tomb Raider (750920) -> solo Definitive Edition (¥19.60), or Trilogy complete (¥15.68) when owning TR2013+Rise', () => {
  const sottr = loadGame(750920);
  const target = getGoalTargetIds(sottr, 'story', []);
  const solo = buildRecommendation(sottr, 'CN', [], target, {}, VALID_NOW);
  assert.equal(solo.primary?.totalMinor, 1960);
  assert.deepEqual(solo.primary?.offerIds, ['sub/1484926']);

  const withSiblings = buildRecommendation(sottr, 'CN', ['app/203160', 'app/391220'], target, {}, VALID_NOW);
  assert.equal(withSiblings.primary?.totalMinor, 1568);
  assert.deepEqual(withSiblings.primary?.offerIds, ['bundle/34203']);
});

test('Metro Exodus (412020) -> unowned Gold (¥19.80), owned base Season Pass (¥11.70), single story DLC (¥5.70)', () => {
  const metro = loadGame(412020);
  const storyTarget = getGoalTargetIds(metro, 'story', []);

  const unowned = buildRecommendation(metro, 'CN', [], storyTarget, {}, VALID_NOW);
  assert.equal(unowned.primary?.totalMinor, 1980);
  assert.deepEqual(unowned.primary?.offerIds, ['sub/298833']);

  const ownBase = buildRecommendation(metro, 'CN', ['app/412020'], storyTarget, {}, VALID_NOW);
  assert.equal(ownBase.primary?.totalMinor, 1170);
  assert.deepEqual(ownBase.primary?.offerIds, ['sub/298462']);

  const onlyTwoColonels = buildRecommendation(metro, 'CN', ['app/412020'], ['app/889920'], {}, VALID_NOW);
  assert.equal(onlyTwoColonels.primary?.totalMinor, 570);
  assert.deepEqual(onlyTwoColonels.primary?.offerIds, ['sub/283700']);

  // If owning both sibling Metro games, Metro Saga Bundle complete quote = 1036 + 819 = 1855 (< 1980)
  const ownSiblings = buildRecommendation(metro, 'CN', ['app/286690', 'app/287390'], storyTarget, {}, VALID_NOW);
  assert.equal(ownSiblings.primary?.totalMinor, 1855);
  assert.deepEqual(ownSiblings.primary?.offerIds, ['bundle/13326']);
});

test('US region pricing works natively without FX conversion', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'US', [], target, {}, VALID_NOW);
  assert.equal(report.currency, 'USD');
  assert.equal(report.primary?.totalMinor, 1499);
  assert.equal(formatMoney(report.primary?.totalMinor, 'USD'), '$ 14.99');
});

test('Promo ended and expired prices exit comparison cleanly', () => {
  const metro = loadGame(412020);
  const target = getGoalTargetIds(metro, 'story', []);
  const afterPromo = buildRecommendation(metro, 'CN', [], target, {}, AFTER_PROMO);
  assert.equal(afterPromo.primary, null);
  assert.equal(afterPromo.hasIncompleteCoverage, true);
  assert.ok(afterPromo.warnings.some((w) => w.reason === 'promo_ended' || w.reason === 'expired'));

  const re4 = loadGame(2050650);
  const re4Story = getGoalTargetIds(re4, 'story', []);
  const expired = buildRecommendation(re4, 'CN', ['app/2050650'], re4Story, {}, AFTER_EXPIRY);
  assert.equal(expired.primary, null);
  assert.ok(expired.warnings.some((w) => w.reason === 'expired'));
});

test('Manual local quote unlocks calculation and marks usesManualQuote=true', () => {
  const metro = loadGame(412020);
  const target = getGoalTargetIds(metro, 'story', []);
  const manual = {
    'CN:sub/298833': { region: 'CN', currency: 'CNY', priceMinor: 3900, updatedAt: '2027-01-06T00:00:00Z' },
  };
  const res = buildRecommendation(metro, 'CN', [], target, manual, AFTER_PROMO);
  assert.ok(res.primary);
  assert.equal(res.primary.totalMinor, 3900);
  assert.equal(res.primary.usesManualQuote, true);
  assert.ok(res.primary.isOptimalLabel.includes('手动报价'));
});

test('Solver tie-break prefers fewer steps and budget fallback sets exhaustive=false', () => {
  const input = {
    owned: [],
    target: ['a', 'b'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'one-a', items: ['a'], kind: 'fixed', price: 1000, region: 'CN', currency: 'CNY' },
      { id: 'one-b', items: ['b'], kind: 'fixed', price: 1000, region: 'CN', currency: 'CNY' },
      { id: 'bundle', items: ['a', 'b'], kind: 'fixed', price: 2000, region: 'CN', currency: 'CNY' },
    ],
  };
  const res = solve(input);
  assert.deepEqual(res, { cost: 2000, ids: ['bundle'] });

  const capped = solveDetailed({ ...input, maxNodes: 1 });
  assert.equal(capped?.exhaustive, false);
});

test('Strict Steam URL parser blocks arbitrary hosts (SSRF guard)', () => {
  assert.deepEqual(parseSteamInput('2050650').kind, 'appId');
  const valid = parseSteamInput('https://store.steampowered.com/app/2050650/Resident_Evil_4/?l=schinese');
  assert.equal(valid.kind, 'appId');
  if (valid.kind === 'appId') assert.equal(valid.appId, 2050650);

  const evil1 = parseSteamInput('https://evil.example/app/2050650/');
  assert.equal(evil1.kind, 'invalid_url');
  const evil2 = parseSteamInput('http://127.0.0.1:8080/app/2050650');
  assert.equal(evil2.kind, 'invalid_url');
  assert.equal(isSafeSteamStoreUrl('https://evil.example/app/2050650'), false);
  assert.equal(isSafeSteamStoreUrl('https://store.steampowered.com/app/2050650/'), true);
  assert.ok(buildSteamSearchUrl('空洞骑士').startsWith('https://store.steampowered.com/search/?term='));
});

test('Share URL omits owned list by default and only includes when explicitly opted in', () => {
  const pub = buildShareUrl('https://steam.thewyj.uk', 2050650, 'CN', 'story', {
    includeOwned: false,
    ownedIds: ['app/2050650'],
  });
  assert.ok(!pub.includes('owned='));

  const withOwned = buildShareUrl('https://steam.thewyj.uk', 2050650, 'CN', 'story', {
    includeOwned: true,
    ownedIds: ['app/2050650'],
  });
  assert.ok(withOwned.includes('owned='));
  const parsed = parseShareParams(new URL(withOwned).search);
  assert.equal(parsed.region, 'CN');
  assert.equal(parsed.goal, 'story');
  assert.deepEqual(parsed.owned, ['app/2050650']);
});

test('Currency parsing rejects negative or malformed strings', () => {
  assert.equal(parseUserPriceToMinor('74.40'), 7440);
  assert.equal(parseUserPriceToMinor('¥ 50'), 5000);
  assert.equal(parseUserPriceToMinor('-10'), null);
  assert.equal(parseUserPriceToMinor('abc'), null);
  assert.equal(parseUserPriceToMinor('12.345'), null);
});
