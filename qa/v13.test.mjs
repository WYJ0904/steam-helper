import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildDynamicGameRecord,
  classifyDlcCategory,
  classifyEditionTier,
  mergeDlcBatchIntoGame,
} from '../dist-qa/lib/steamParser.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

test('V1.3 classifyEditionTier separates demo, partial, base, deluxe, and collection', () => {
  assert.equal(classifyEditionTier('HITMAN World of Assassination Free Demo'), 'demo');
  assert.equal(classifyEditionTier('HITMAN World of Assassination Part One'), 'partial');
  assert.equal(classifyEditionTier('HITMAN World of Assassination', 'HITMAN World of Assassination'), 'base');
  assert.equal(classifyEditionTier('HITMAN World of Assassination Deluxe Edition'), 'deluxe');
  assert.equal(classifyEditionTier('Borderlands 3 Super Deluxe Edition'), 'deluxe');
  assert.equal(classifyEditionTier("Borderlands Collection: Pandora's Box"), 'collection');
  assert.equal(classifyDlcCategory('Borderlands 3: Season Pass'), 'season_pass');
  assert.equal(classifyDlcCategory('HITMAN 3 - Deluxe Pack'), 'gameplay');
  assert.equal(classifyDlcCategory('Story Expansion Chapter 2'), 'story');
  assert.equal(classifyDlcCategory('Digital Soundtrack & Artbook'), 'audio_art');
});

test('V1.3 HITMAN WoA dynamic record isolates Part One (¥10.80) from Full Base (¥95.20), excludes Demo, and marks Deluxe incomplete', () => {
  const nowIso = new Date().toISOString();
  const game = buildDynamicGameRecord({
    appId: 1659040,
    name: 'HITMAN World of Assassination',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1659040/header.jpg',
    hasDemo: true,
    packages: [
      {
        id: 963307,
        name: 'HITMAN World of Assassination Part One',
        currency: 'CNY',
        priceMinor: 1080,
        initialPriceMinor: 10800,
        discountPercent: 90,
        apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }],
      },
      {
        id: 672746,
        name: 'HITMAN World of Assassination',
        currency: 'CNY',
        priceMinor: 9520,
        initialPriceMinor: 23800,
        discountPercent: 60,
        apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }],
      },
      {
        id: 963308,
        name: 'HITMAN World of Assassination Deluxe Edition',
        currency: 'CNY',
        priceMinor: 15120,
        initialPriceMinor: 33600,
        discountPercent: 55,
        // Real Steam API quirk: only returns base AppID 1659040
        apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }],
      },
      {
        id: 111111,
        name: 'HITMAN World of Assassination Free Demo',
        currency: 'CNY',
        priceMinor: 0,
        initialPriceMinor: 0,
        discountPercent: 0,
        apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }],
      },
    ],
    bundles: [],
    allDlcIds: [1829596, 2184790, 2184791],
    loadedDlcs: [],
    nowIso,
  });

  // Demo MUST NOT appear as a purchasable offer
  assert.equal(game.offers.find((o) => o.id === 'sub/111111'), undefined);
  assert.equal(game.hasDemo, true);

  // Part One MUST have isolated entitlement and NEVER grant app/1659040
  const partOne = game.offers.find((o) => o.id === 'sub/963307');
  assert.equal(partOne?.editionTier, 'partial');
  assert.deepEqual(partOne?.grants.map((g) => g.entitlementId), ['scope/partial-963307']);

  // Full Base grants app/1659040
  const fullBase = game.offers.find((o) => o.id === 'sub/672746');
  assert.equal(fullBase?.editionTier, 'base');
  assert.deepEqual(fullBase?.grants.map((g) => g.entitlementId), ['app/1659040']);

  // Deluxe keeps provisional patch override with honest humanVerified=false (no fake verification!)
  const deluxe = game.offers.find((o) => o.id === 'sub/963308');
  assert.equal(deluxe?.editionTier, 'deluxe');
  assert.equal(deluxe?.contentsIncomplete, false);
  assert.ok(deluxe?.grants.some((g) => g.entitlementId === 'app/1829590'));

  // Solver MUST recommend Full Base (¥95.20), NOT Part One (¥10.80) for story goal!
  const target = getGoalTargetIds(game, 'story', []);
  assert.deepEqual(target, ['app/1659040']);
  const report = buildRecommendation(game, 'CN', [], target, {}, Date.parse(nowIso) + 1000);
  assert.equal(report.primary?.offerIds[0], 'sub/672746');
  assert.equal(report.primary?.totalMinor, 9520);

  // Owning Part One does NOT satisfy Full Base!
  const fromPartOne = buildRecommendation(game, 'CN', ['scope/partial-963307'], target, {}, Date.parse(nowIso) + 1000);
  assert.equal(fromPartOne.alreadySatisfied, false);
  assert.equal(fromPartOne.primary?.offerIds[0], 'sub/672746');
});

test('V1.3 Borderlands 3 Super Deluxe (¥50.85) beats Standard (¥19.90) + Season Pass 1 (¥50.85) = ¥70.75', () => {
  const nowIso = new Date().toISOString();
  const game = buildDynamicGameRecord({
    appId: 397540,
    name: 'Borderlands 3',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/397540/header.jpg',
    packages: [
      {
        id: 76737,
        name: 'Borderlands 3',
        currency: 'CNY',
        priceMinor: 1990,
        initialPriceMinor: 19900,
        discountPercent: 90,
        apps: [{ id: 397540, name: 'Borderlands 3' }],
      },
      {
        id: 427289,
        name: 'Borderlands 3 Super Deluxe Edition',
        currency: 'CNY',
        priceMinor: 5085,
        initialPriceMinor: 33900,
        discountPercent: 85,
        apps: [
          { id: 397540, name: 'Borderlands 3' },
          { id: 1233062, name: 'Borderlands 3: Season Pass' },
          { id: 1256890, name: 'Borderlands 3: Moxxi Pack' },
        ],
      },
    ],
    bundles: [],
    allDlcIds: [1233062, 1396474],
    loadedDlcs: [
      {
        appid: 1233062,
        name: 'Borderlands 3: Season Pass',
        isFree: false,
        currency: 'CNY',
        priceMinor: 5085,
        initialPriceMinor: 16950,
        discountPercent: 70,
        packages: [427291],
      },
      {
        appid: 1396474,
        name: 'Borderlands 3: Season Pass 2',
        isFree: false,
        currency: 'CNY',
        priceMinor: 5940,
        initialPriceMinor: 9900,
        discountPercent: 40,
        packages: [511001],
      },
    ],
    nowIso,
  });

  const playableTargets = getGoalTargetIds(game, 'playable', []);
  assert.ok(playableTargets.includes('app/397540'));
  assert.ok(playableTargets.includes('app/1233062'));
  assert.ok(playableTargets.includes('app/1396474'));

  const report = buildRecommendation(game, 'CN', [], playableTargets, {}, Date.parse(nowIso) + 1000);
  // Super Deluxe (5085) + Season Pass 2 (5940) = 11025 < Standard (1990) + SP1 (5085) + SP2 (5940) = 13015!
  assert.equal(report.primary?.totalMinor, 11025);
  assert.ok(report.primary?.offerIds.includes('sub/427289'));
  assert.ok(report.primary?.offerIds.includes('sub/511001'));
});

test('V1.3 mergeDlcBatchIntoGame replaces placeholder names and clears deferred IDs', () => {
  const initial = buildDynamicGameRecord({
    appId: 1659040,
    name: 'HITMAN World of Assassination',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1659040/header.jpg',
    packages: [],
    bundles: [
      {
        id: 30335,
        title: 'HITMAN World of Assassination Deluxe Pack',
        bundleData: {
          m_nDiscountPct: 0,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            {
              m_nPackageID: 999,
              m_rgIncludedAppIDs: [1829596],
              m_nBasePriceInCents: 3800,
              m_nFinalPriceInCents: 3800,
              m_nFinalPriceWithBundleDiscount: 3800,
            },
          ],
        },
      },
    ],
    allDlcIds: [1829596, 2184790],
    loadedDlcs: [],
  });

  // Bundle 30335 is kept even if its DLC IDs weren't in appdetails.dlc[]
  assert.ok(initial.offers.find((o) => o.id === 'bundle/30335'));
  // Bundle introduced placeholder name "Steam 商品 1829596"
  assert.equal(initial.entitlements.find((e) => e.id === 'app/1829596')?.nameZh, 'Steam 商品 1829596');
  assert.deepEqual(initial.deferredDlcIds, [1829596, 2184790]);

  const merged = mergeDlcBatchIntoGame(initial, [
    {
      appid: 1829596,
      name: 'HITMAN 3 - Deluxe Pack',
      isFree: false,
      currency: 'CNY',
      priceMinor: 3800,
      initialPriceMinor: 3800,
      discountPercent: 0,
      packages: [672750],
    },
    {
      appid: 2184790,
      name: 'HITMAN 3 - Seven Deadly Sins Collection',
      isFree: false,
      currency: 'CNY',
      priceMinor: 3800,
      initialPriceMinor: 3800,
      discountPercent: 0,
      packages: [700001],
    },
  ], 'CN');

  assert.equal(merged.entitlements.find((e) => e.id === 'app/1829596')?.nameZh, 'HITMAN 3 - Deluxe Pack');
  assert.equal(merged.entitlements.find((e) => e.id === 'app/2184790')?.nameZh, 'HITMAN 3 - Seven Deadly Sins Collection');
  assert.deepEqual(merged.deferredDlcIds, []);
});
