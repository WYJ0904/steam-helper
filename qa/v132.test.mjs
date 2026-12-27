import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildDynamicGameRecord,
  isStandaloneDlc,
  mergeDlcBatchIntoGame,
} from '../dist-qa/lib/steamParser.js';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { resolveEffectiveOwned } from '../dist-qa/solver/ownership.js';

test('V1.3.2 DOOM Eternal 3-dimension expansion checks: app/1098291 & mixed sub/370432 require base; HTML-verified Part One/Two are standalone without base campaign', () => {
  const nowIso = new Date().toISOString();
  // Without HTML prerequisite check, type=game && !fullgame MUST NOT be assumed standalone (BUG-01)!
  assert.equal(
    isStandaloneDlc(
      { appid: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack', appType: 'game', fullgameAppId: null, isFree: false, currency: 'CNY', priceMinor: 7630, initialPriceMinor: 10900, discountPercent: 30, packages: [370432] },
      782330,
    ),
    false,
  );
  // With HTML check confirming official base-game notice on 1098291 -> definitely NOT standalone!
  assert.equal(
    isStandaloneDlc(
      { appid: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, hasBaseGameRequirementNotice: true, baseGameRequirementText: '此内容需要《DOOM Eternal》基础游戏才能游玩', isFree: false, currency: 'CNY', priceMinor: 7630, initialPriceMinor: 10900, discountPercent: 30, packages: [370432] },
      782330,
    ),
    false,
  );
  // With HTML check confirming NO DLC bubble and NO base-game notice on Part One (1098292) -> standalone!
  assert.equal(
    isStandaloneDlc(
      { appid: 1098292, name: 'Ancient Gods Part One', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, dlcBubbleBaseAppId: null, hasBaseGameRequirementNotice: false, standalonePurchaseVerified: true, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370435] },
      782330,
    ),
    true,
  );
  assert.equal(
    isStandaloneDlc(
      { appid: 1233062, name: 'Borderlands 3: Season Pass', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5085, initialPriceMinor: 16950, discountPercent: 70, packages: [] },
      397540,
    ),
    false,
  );

  const doom = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [
      { id: 235874, name: 'DOOM Eternal Standard Edition', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] },
      {
        id: 370432,
        name: '《DOOM Eternal: The Ancient Gods》扩展包',
        currency: 'CNY',
        priceMinor: 7630,
        initialPriceMinor: 10900,
        discountPercent: 30,
        apps: [
          { id: 1098291, name: 'Expansion Pack' },
          { id: 1098292, name: 'Part One' },
          { id: 1098293, name: 'Part Two' },
          { id: 4764470, name: '《DOOM Eternal》：完整装饰包' },
        ],
      },
      { id: 370438, name: '《DOOM Eternal: The Ancient Gods》第2章', currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, apps: [{ id: 1098293, name: 'Part Two' }] },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [
      {
        appid: 1098291,
        name: 'DOOM Eternal: The Ancient Gods Expansion Pack',
        shortDescription: '收录第1章与第2章战役扩展包',
        appType: 'game',
        fullgameAppId: null,
        htmlPrerequisiteChecked: true,
        dlcBubbleBaseAppId: null,
        hasBaseGameRequirementNotice: true,
        baseGameRequirementText: '此内容需要《DOOM Eternal》基础游戏才能游玩',
        standalonePurchaseVerified: false,
        isFree: false,
        currency: 'CNY',
        priceMinor: 7630,
        initialPriceMinor: 10900,
        discountPercent: 30,
        packages: [370432],
      },
      {
        appid: 1098292,
        name: 'DOOM Eternal: The Ancient Gods - Part One',
        shortDescription: '首个战役扩展包',
        appType: 'game',
        fullgameAppId: null,
        htmlPrerequisiteChecked: true,
        dlcBubbleBaseAppId: null,
        hasBaseGameRequirementNotice: false,
        standalonePurchaseVerified: true,
        isFree: false,
        currency: 'CNY',
        priceMinor: 4320,
        initialPriceMinor: 5400,
        discountPercent: 20,
        packages: [370435],
      },
      {
        appid: 1098293,
        name: 'DOOM Eternal: The Ancient Gods - Part Two',
        shortDescription: '第二个战役扩展包',
        appType: 'game',
        fullgameAppId: null,
        htmlPrerequisiteChecked: true,
        dlcBubbleBaseAppId: null,
        hasBaseGameRequirementNotice: false,
        standalonePurchaseVerified: true,
        isFree: false,
        currency: 'CNY',
        priceMinor: 4320,
        initialPriceMinor: 5400,
        discountPercent: 20,
        packages: [370438],
      },
      {
        appid: 4764470,
        name: '《DOOM Eternal》：完整装饰包',
        shortDescription: '全部装饰包与大师收藏',
        appType: 'dlc',
        fullgameAppId: 782330,
        isFree: false,
        currency: 'CNY',
        priceMinor: 4320,
        initialPriceMinor: 5400,
        discountPercent: 20,
        packages: [1656790],
      },
    ],
    nowIso,
  });

  // sub/370432 contains app/1098291 (requires base) & app/4764470 (DLC bubble requiring 782330) -> MUST require base!
  const expPkg = doom.offers.find((o) => o.id === 'sub/370432');
  const part2Pkg = doom.offers.find((o) => o.id === 'sub/370438');
  assert.deepEqual(expPkg?.requires, ['app/782330']);
  assert.equal(expPkg?.playability, 'requires_base');
  assert.equal(expPkg?.grantsBaseCampaign, false);
  // Part Two sub/370438 (ONLY 1098293, HTML-verified standalone) -> standalone, does NOT grant base campaign!
  assert.deepEqual(part2Pkg?.requires, []);
  assert.equal(part2Pkg?.playability, 'standalone');
  assert.equal(part2Pkg?.grantsBaseCampaign, false);
  assert.equal(part2Pkg?.editionTier, 'expansion');
});

test('V1.3.2 Borderlands 3 bundle/94516 (all app_type=dlc) is single-game deluxe, while bundle/92025 (other games) is collection', () => {
  const nowIso = new Date().toISOString();
  const bl3 = buildDynamicGameRecord({
    appId: 397540,
    name: '无主之地3',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/397540/header.jpg',
    packages: [
      { id: 76737, name: 'Borderlands 3', currency: 'CNY', priceMinor: 1990, initialPriceMinor: 19900, discountPercent: 90, apps: [{ id: 397540, name: '无主之地3' }] },
      { id: 427289, name: 'Borderlands 3: Super Deluxe Edition', currency: 'CNY', priceMinor: 5085, initialPriceMinor: 33900, discountPercent: 85, apps: [{ id: 397540, name: '无主之地3' }, { id: 1233062, name: 'Borderlands 3: Season Pass' }, { id: 1256890, name: 'Borderlands 3: Digital Deluxe Extras' }] },
    ],
    bundles: [
      {
        id: 94516,
        title: '无主之地：潘多拉魔盒典藏版',
        description: '关于此捆绑包 《无主之地3：终极版》是至臻完美的《无主之地3》版本。',
        bundleData: {
          m_nDiscountPct: 49,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 1015 },
            { m_nPackageID: 1905373, m_rgIncludedAppIDs: [1233062], m_nBasePriceInCents: 16950, m_nFinalPriceInCents: 5085, m_nFinalPriceWithBundleDiscount: 2739 },
            { m_nPackageID: 1905400, m_rgIncludedAppIDs: [1396474], m_nBasePriceInCents: 9900, m_nFinalPriceInCents: 5940, m_nFinalPriceWithBundleDiscount: 3029 },
            { m_nPackageID: 1905047, m_rgIncludedAppIDs: [1537990], m_nBasePriceInCents: 2900, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
      {
        id: 92025,
        title: '无主之地：潘多拉魔盒典藏版',
        description: '收录《无主之地》系列全部正传游戏。',
        bundleData: {
          m_nDiscountPct: 60,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 800 },
            { m_nPackageID: 28000, m_rgIncludedAppIDs: [49520], m_nBasePriceInCents: 6400, m_nFinalPriceInCents: 1600, m_nFinalPriceWithBundleDiscount: 640 },
          ],
        },
      },
    ],
    allDlcIds: [1233062, 1396474],
    loadedDlcs: [
      { appid: 1233062, name: 'Borderlands 3: Season Pass', shortDescription: 'four story campaign add-ons', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5085, initialPriceMinor: 16950, discountPercent: 70, packages: [] },
      { appid: 1396474, name: 'Borderlands 3: Season Pass 2', shortDescription: 'new modes and missions, 4th skill tree', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5940, initialPriceMinor: 9900, discountPercent: 40, packages: [] },
    ],
    itemAppMeta: {
      1537990: { name: 'Borderlands 3: Multiverse Disciples Amara Cosmetic Pack', appType: 'dlc' },
      1256890: { name: 'Borderlands 3: Digital Deluxe Extras', appType: 'dlc' },
      49520: { name: 'Borderlands 2', appType: 'game' },
    },
    nowIso,
  });

  const ult = bl3.offers.find((o) => o.id === 'bundle/94516');
  const pandora = bl3.offers.find((o) => o.id === 'bundle/92025');
  assert.equal(ult?.editionTier, 'deluxe'); // single-game Ultimate Edition, NOT 跨作合集!
  assert.equal(pandora?.editionTier, 'collection'); // contains Borderlands 2 ('game') -> 跨作合集!
  assert.equal(bl3.entitlements.find((e) => e.id === 'app/1537990')?.isCrossGame, undefined);
  assert.equal(bl3.entitlements.find((e) => e.id === 'app/49520')?.isCrossGame, true);
});

test('V1.3.2 initial parse and batch DLC merge produce identical standalone/story/requires semantics', () => {
  const nowIso = new Date().toISOString();
  const dlcSample = {
    appid: 1098293,
    name: 'DOOM Eternal: The Ancient Gods - Part Two',
    shortDescription: '第二个战役扩展包',
    appType: 'game',
    fullgameAppId: null,
    htmlPrerequisiteChecked: true,
    dlcBubbleBaseAppId: null,
    hasBaseGameRequirementNotice: false,
    standalonePurchaseVerified: true,
    isFree: false,
    currency: 'CNY',
    priceMinor: 4320,
    initialPriceMinor: 5400,
    discountPercent: 20,
    packages: [370438],
  };

  const initial = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [{ id: 235874, name: 'Standard', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] }],
    bundles: [],
    allDlcIds: [1098293],
    loadedDlcs: [dlcSample],
    nowIso,
  });

  const beforeBatch = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [{ id: 235874, name: 'Standard', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] }],
    bundles: [],
    allDlcIds: [1098293],
    loadedDlcs: [],
    nowIso,
  });
  const afterBatch = mergeDlcBatchIntoGame(beforeBatch, [dlcSample], 'CN', nowIso);

  const oInit = initial.offers.find((o) => o.id === 'sub/370438');
  const oBatch = afterBatch.offers.find((o) => o.id === 'sub/370438');
  assert.deepEqual(oBatch?.requires, oInit?.requires);
  assert.equal(oBatch?.editionTier, oInit?.editionTier);
  assert.equal(oBatch?.prices.CN?.priceMinor, oInit?.prices.CN?.priceMinor);
  assert.equal(afterBatch.entitlements.find((e) => e.id === 'app/1098293')?.category, initial.entitlements.find((e) => e.id === 'app/1098293')?.category);
});

test('V1.3.2 never guesses extra contents for incomplete Deluxe edition packages', () => {
  const nowIso = new Date().toISOString();
  const game = buildDynamicGameRecord({
    appId: 812140,
    name: "Assassin's Creed Odyssey",
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/812140/header.jpg',
    packages: [
      { id: 349018, name: '标准版', currency: 'CNY', priceMinor: 4960, initialPriceMinor: 24800, discountPercent: 80, apps: [{ id: 812140, name: 'AC Odyssey' }] },
      { id: 349028, name: '黄金版', currency: 'CNY', priceMinor: 8160, initialPriceMinor: 40800, discountPercent: 80, apps: [{ id: 812140, name: 'AC Odyssey' }] },
    ],
    bundles: [],
    allDlcIds: [937890],
    loadedDlcs: [
      { appid: 937890, name: 'Season Pass', shortDescription: 'two new story arcs', appType: 'dlc', fullgameAppId: 812140, isFree: false, currency: 'CNY', priceMinor: 3960, initialPriceMinor: 19800, discountPercent: 80, packages: [] },
    ],
    nowIso,
  });
  const gold = game.offers.find((o) => o.id === 'sub/349028');
  assert.equal(gold?.contentsIncomplete, true);
  assert.deepEqual(gold?.grants.map((g) => g.entitlementId), ['app/812140']); // NEVER guessed Season Pass!
  assert.equal(game.dataTrust, 'partial');
  const rec = buildRecommendation(game, 'CN', [], getGoalTargetIds(game, 'story', []), {}, Date.parse(nowIso) + 1000);
  assert.ok(!rec.primary?.isOptimalLabel.includes('已核实方案中最低'));
});

test('P0-1: DOOM Eternal mixed sub/370432 requires base (1098291+4764470), HTML-verified Part One/Two are standalone, and onDemand preserves type=game expansion price', async () => {
  const nowIso = '2026-12-27T03:00:00Z';
  const doom = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [
      { id: 235874, name: 'DOOM Eternal Standard Edition', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] },
      {
        id: 370432,
        name: '《DOOM Eternal: The Ancient Gods》扩展包',
        currency: 'CNY',
        priceMinor: 7630,
        initialPriceMinor: 10900,
        discountPercent: 30,
        apps: [
          { id: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack' },
          { id: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One' },
          { id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' },
          { id: 4764470, name: '《DOOM Eternal》：完整装饰包' },
        ],
      },
      { id: 370438, name: '《DOOM Eternal: The Ancient Gods》第2章', currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, apps: [{ id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' }] },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [
      { appid: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack', shortDescription: '收录第1章与第2章战役扩展包', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, hasBaseGameRequirementNotice: true, baseGameRequirementText: '此内容需要《DOOM Eternal》基础游戏才能游玩', standalonePurchaseVerified: false, isFree: false, currency: 'CNY', priceMinor: 7630, initialPriceMinor: 10900, discountPercent: 30, packages: [370432] },
      { appid: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One', shortDescription: '首个战役扩展包', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, dlcBubbleBaseAppId: null, hasBaseGameRequirementNotice: false, standalonePurchaseVerified: true, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370435] },
      { appid: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two', shortDescription: '第二个战役扩展包', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, dlcBubbleBaseAppId: null, hasBaseGameRequirementNotice: false, standalonePurchaseVerified: true, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370438] },
      { appid: 4764470, name: '《DOOM Eternal》：完整装饰包', shortDescription: '全部装饰包与大师收藏', appType: 'dlc', fullgameAppId: 782330, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [1656790] },
    ],
    nowIso,
  });

  // sub/370432 contains app/1098291 (requires base) & app/4764470 (DLC requiring base) -> MUST require app/782330!
  const expPkg = doom.offers.find((o) => o.id === 'sub/370432');
  const part1Pkg = doom.offers.find((o) => o.id === 'sub/370435');
  const part2Pkg = doom.offers.find((o) => o.id === 'sub/370438');
  const cosPkg = doom.offers.find((o) => o.id === 'sub/1656790');
  assert.deepEqual(expPkg?.requires, ['app/782330']);
  assert.deepEqual(part1Pkg?.requires, []);
  assert.deepEqual(part2Pkg?.requires, []);
  assert.deepEqual(cosPkg?.requires, ['app/782330']); // Pure cosmetic DLC still requires base

  // onDemand preserves real price & packages for parent-listed type='game' expansion (BUG-05)
  const mockFetcher = async (url) => {
    const id = new URL(url.toString()).searchParams.get('appids');
    const fixtures = {
      '782330': { success: true, data: { steam_appid: 782330, name: 'DOOM Eternal', type: 'game', is_free: false, dlc: [1098292], packages: [235874] } },
      '1098292': { success: true, data: { steam_appid: 1098292, name: 'Ancient Gods Part One', type: 'game', is_free: false, packages: [370435], price_overview: { currency: 'CNY', initial: 5400, final: 4320, discount_percent: 20 } } },
    };
    return new Response(JSON.stringify({ [id]: fixtures[id] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const lookup = createSteamLookup({ allowStore: true, fetcher: mockFetcher, maxDlcFetch: 6 });
  const payload = await lookup.lookup('782330', 'CN');
  const p1 = payload.dlcItems?.find((d) => d.appid === 1098292);
  assert.equal(p1?.parentVerified, false);
  assert.equal(p1?.priceMinor, 4320);
  assert.deepEqual(p1?.packages, [370435]);
});

test('P0-2: BL3 official ¥67.83 bundle/94516 with 22 Steam-confirmed ¥0 bundled items wins playable (saving ¥42.42) without relaxing unverified-zero guard', () => {
  const nowIso = '2026-12-27T03:00:00Z';
  const zeroItems = Array.from({ length: 22 }, (_, i) => ({
    m_nPackageID: 1905055 + i,
    m_rgIncludedAppIDs: [1361830 + i],
    m_nBasePriceInCents: 0,
    m_nFinalPriceInCents: 0,
    m_nFinalPriceWithBundleDiscount: 0,
  }));
  const itemAppMeta = Object.fromEntries(
    zeroItems.map((it) => [it.m_rgIncludedAppIDs[0], { name: `BL3 Cosmetic Pack ${it.m_rgIncludedAppIDs[0]}`, appType: 'dlc' }]),
  );

  const bl3 = buildDynamicGameRecord({
    appId: 397540,
    name: '无主之地3',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/397540/header.jpg',
    packages: [
      { id: 76737, name: 'Borderlands 3', currency: 'CNY', priceMinor: 1990, initialPriceMinor: 19900, discountPercent: 90, apps: [{ id: 397540, name: '无主之地3' }] },
      { id: 427289, name: 'Borderlands 3: Super Deluxe Edition', currency: 'CNY', priceMinor: 5085, initialPriceMinor: 33900, discountPercent: 85, apps: [{ id: 397540, name: '无主之地3' }, { id: 1233062, name: 'Borderlands 3: Season Pass' }] },
    ],
    bundles: [
      {
        id: 94516,
        title: '无主之地：潘多拉魔盒典藏版',
        description: '关于此捆绑包 《无主之地3：终极版》是至臻完美的《无主之地3》版本。',
        officialPriceMinor: 6783,
        freeItemAppIds: zeroItems.map((it) => it.m_rgIncludedAppIDs[0]),
        bundleData: {
          m_nDiscountPct: 49,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 1015 },
            { m_nPackageID: 1905373, m_rgIncludedAppIDs: [1233062], m_nBasePriceInCents: 17900, m_nFinalPriceInCents: 5370, m_nFinalPriceWithBundleDiscount: 2739 },
            { m_nPackageID: 1905400, m_rgIncludedAppIDs: [1396474], m_nBasePriceInCents: 9900, m_nFinalPriceInCents: 5940, m_nFinalPriceWithBundleDiscount: 3029 },
            ...zeroItems,
          ],
        },
      },
    ],
    allDlcIds: [1233062, 1396474],
    loadedDlcs: [
      { appid: 1233062, name: 'Borderlands 3: Season Pass', shortDescription: 'four story campaign add-ons', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5370, initialPriceMinor: 17900, discountPercent: 70, packages: [] },
      { appid: 1396474, name: 'Borderlands 3: Season Pass 2', shortDescription: 'new modes and missions', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5940, initialPriceMinor: 9900, discountPercent: 40, packages: [] },
    ],
    itemAppMeta,
    nowIso,
  });

  const bun = bl3.offers.find((o) => o.id === 'bundle/94516');
  assert.equal(bun?.prices.CN?.priceMinor, 6783);
  assert.equal(bun?.prices.CN?.isEstimated, true);
  assert.equal(bun?.editionTier, 'deluxe');

  // Playable goal: bundle/94516 (¥67.83) beats Super Deluxe (¥50.85) + SP2 (¥59.40) = ¥110.25 by ¥42.42!
  const playableRec = buildRecommendation(bl3, 'CN', [], getGoalTargetIds(bl3, 'playable', []), {}, Date.parse(nowIso) + 1000);
  assert.deepEqual(playableRec.primary?.offerIds, ['bundle/94516']);
  assert.equal(playableRec.primary?.totalMinor, 6783);
  assert.equal(playableRec.alternatives[0]?.totalMinor, 11025);
  assert.equal(playableRec.alternatives[0]?.diffFromPrimaryMinor, 4242);
});

test('P0-3: HITMAN sub/963308 Deluxe and sub/1230412 Upgrade Pack containment covers all 7 location sub-apps, Part One scope, and Deluxe DLCs cleanly', () => {
  const nowIso = '2026-12-27T03:15:00Z';
  const hitman = buildDynamicGameRecord({
    appId: 1659040,
    name: 'HITMAN World of Assassination',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1659040/header.jpg',
    packages: [
      { id: 963307, name: 'HITMAN World of Assassination Part One', currency: 'CNY', priceMinor: 1080, initialPriceMinor: 10800, discountPercent: 90, apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }] },
      { id: 672746, name: 'HITMAN World of Assassination', currency: 'CNY', priceMinor: 9520, initialPriceMinor: 23800, discountPercent: 60, apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }] },
      { id: 963308, name: 'HITMAN World of Assassination Deluxe Edition', currency: 'CNY', priceMinor: 15120, initialPriceMinor: 33600, discountPercent: 55, apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }] },
      { id: 1230412, name: 'HITMAN World of Assassination Upgrade Pack', currency: 'CNY', priceMinor: 8840, initialPriceMinor: 13600, discountPercent: 35, apps: [{ id: 1829603, name: 'HITMAN 3 - Berlin' }] },
    ],
    bundles: [],
    allDlcIds: [1829587, 1829590, 1829591],
    loadedDlcs: [],
    itemAppMeta: {
      1829587: { name: 'HITMAN 3 - Seven Deadly Sins Collection', appType: 'dlc' },
      1829590: { name: 'HITMAN 3 Access Pass: HITMAN 2 Expansion', appType: 'dlc' },
      1829591: { name: 'HITMAN 3 - Deluxe Pack', appType: 'dlc' },
    },
    nowIso,
  });

  // Even BEFORE batch DLC load, 1829590 is classified as 'story' via itemAppMeta!
  assert.equal(hitman.entitlements.find((e) => e.id === 'app/1829590')?.category, 'story');

  // Full Base (app/1659040) transitively covers Part One scope + all 7 Upgrade Pack location sub-apps
  const effBase = resolveEffectiveOwned(hitman, ['app/1659040']);
  assert.ok(effBase.effectiveIds.includes('scope/partial-963307'));
  for (const id of ['app/1829592', 'app/1829600', 'app/1829601', 'app/1829602', 'app/1829603', 'app/1829604', 'app/1829605']) {
    assert.ok(effBase.effectiveIds.includes(id), `Full base must cover ${id}`);
  }

  // Upgrade Pack sub/1230412 grants all 7 sub-apps + full base and requires Part One
  const upg = hitman.offers.find((o) => o.id === 'sub/1230412');
  assert.deepEqual(upg?.requires, ['scope/partial-963307']);
  assert.ok(upg?.grants.some((g) => g.entitlementId === 'app/1659040'));
  assert.ok(upg?.grants.some((g) => g.entitlementId === 'app/1829592'));

  // Deluxe Edition sub/963308 has direct official sub/963308 evidence AND covers all 3 Deluxe Pack DLCs
  const del = hitman.offers.find((o) => o.id === 'sub/963308');
  assert.ok(del?.grants.some((g) => g.entitlementId === 'app/1829587' && g.evidence.sourceUrl.includes('/sub/963308/')));
  assert.ok(del?.grants.some((g) => g.entitlementId === 'app/1829590'));
  assert.ok(del?.grants.some((g) => g.entitlementId === 'app/1829591'));
});
