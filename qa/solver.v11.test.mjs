import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadGame(appId) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, 'src', 'data', 'games', `${appId}.json`), 'utf8'));
}

const NOW = Date.parse('2026-12-27T00:45:00Z');

test('V1.1 Metro Exodus: owns base + season pass (only app/924220 checked) + story -> ¥0, both story DLCs covered', () => {
  const metro = loadGame(412020);
  const target = getGoalTargetIds(metro, 'story', []);
  const report = buildRecommendation(metro, 'CN', ['app/412020', 'app/924220'], target, {}, NOW);
  assert.equal(report.alreadySatisfied, true, 'season pass should expand to cover both story DLCs');
  assert.deepEqual(report.missingIds, []);
  assert.equal(report.primary?.totalMinor, 0);
  assert.deepEqual(report.primary?.offerIds, []);
});

test('V1.1 Metro Exodus: owns base + both standalone DLCs + story/playable -> ¥0, never recommends season pass', () => {
  const metro = loadGame(412020);
  for (const goal of ['story', 'playable']) {
    const target = getGoalTargetIds(metro, goal, []);
    const report = buildRecommendation(metro, 'CN', ['app/412020', 'app/889920', 'app/889921'], target, {}, NOW);
    assert.equal(report.alreadySatisfied, true, `goal=${goal} should be satisfied when both DLCs are owned`);
    assert.equal(report.primary?.totalMinor, 0);
    assert.ok(!report.primary?.offerIds.includes('sub/298462'));
  }
});

test('V1.1 Metro Exodus: owns base + Two Colonels -> only Sam Story ¥7.20', () => {
  const metro = loadGame(412020);
  const target = getGoalTargetIds(metro, 'story', []);
  const report = buildRecommendation(metro, 'CN', ['app/412020', 'app/889920'], target, {}, NOW);
  assert.equal(report.primary?.totalMinor, 720);
  assert.deepEqual(report.primary?.offerIds, ['sub/283703']);
});

test('V1.1 Metro Exodus: owns base only + story -> Season Pass ¥11.70 vs separate ¥12.90 (saves ¥1.20)', () => {
  const metro = loadGame(412020);
  const target = getGoalTargetIds(metro, 'story', []);
  const report = buildRecommendation(metro, 'CN', ['app/412020'], target, {}, NOW);
  assert.equal(report.primary?.totalMinor, 1170);
  assert.deepEqual(report.primary?.offerIds, ['sub/298462']);
  const sep = report.alternatives.find((a) => a.totalMinor === 1290);
  assert.ok(sep, 'should include separate DLC alternative ¥12.90');
  assert.equal(sep.diffFromPrimaryMinor, 120);
});

test('V1.1 RE4: owns Gold Edition + playable -> ONLY free Mercenaries, no ¥146.16 trilogy alternative!', () => {
  const re4 = loadGame(2050650);
  const gold = re4.offers.find((o) => o.id === 'sub/994065');
  const owned = gold.grants.map((g) => g.entitlementId);
  const target = getGoalTargetIds(re4, 'playable', []);
  const report = buildRecommendation(re4, 'CN', owned, target, {}, NOW);
  assert.equal(report.alreadySatisfied, false);
  assert.deepEqual(report.missingIds, ['app/2109315']);
  assert.equal(report.primary?.totalMinor, 0);
  assert.equal(report.primary?.freeOffers?.length, 1);
  assert.equal(report.primary?.paidOffers?.length, 0);
  assert.equal(report.alternatives.length, 0, 'must NOT recommend ¥146.16 trilogy to replace a free DLC');
});

test('V1.1 RE4: owns base + playable -> distinguishes paid Gold Edition (1) and free Mercenaries (1)', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'playable', []);
  const report = buildRecommendation(re4, 'CN', ['app/2050650'], target, {}, NOW);
  assert.equal(report.primary?.totalMinor, 7440);
  assert.equal(report.primary?.paidOffers?.length, 1);
  assert.equal(report.primary?.freeOffers?.length, 1);
});

test('V1.1 RE4: unowned story -> Gold ¥74.40 vs separate ¥99.50 (diff ¥25.10)', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'CN', [], target, {}, NOW);
  assert.equal(report.primary?.totalMinor, 7440);
  const alt = report.alternatives.find((a) => a.totalMinor === 9950);
  assert.ok(alt);
  assert.equal(alt.diffFromPrimaryMinor, 2510);
});

test('V1.1 RE4: owns standard edition + story -> Separate Ways ¥50.00 vs Gold ¥74.40 (+¥24.40)', () => {
  const re4 = loadGame(2050650);
  const target = getGoalTargetIds(re4, 'story', []);
  const report = buildRecommendation(re4, 'CN', ['app/2050650'], target, {}, NOW);
  assert.equal(report.primary?.totalMinor, 5000);
  const alt = report.alternatives.find((a) => a.totalMinor === 7440);
  assert.ok(alt);
  assert.equal(alt.diffFromPrimaryMinor, 2440);
});
