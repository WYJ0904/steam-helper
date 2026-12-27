import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildDynamicGameRecord,
  classifyDlcCategory,
  classifyEditionTier,
  detectContainsStory,
  mergeDlcBatchIntoGame,
} from '../dist-qa/lib/steamParser.js';
import { VERIFIED_GAME_PATCHES } from '../dist-qa/data/verifiedPatches.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

test('V1.3.1 description-aware Season Pass detection includes story passes in story goal', () => {
  assert.equal(
    detectContainsStory(
      'Borderlands 3: Season Pass',
      'Continue your Borderlands 3 adventure with exclusive cosmetic items and four story campaign add-ons!',
    ),
    true,
  );
  assert.equal(
    detectContainsStory(
      'Tom Clancy Ghost Recon Breakpoint Year 1 Pass',
      '季票包含女妖的呼唤第一天任务、继续推进主线剧情的两段冒险（深层政府和超然）',
    ),
    true,
  );
  assert.equal(
    detectContainsStory(
      '《DOOM Eternal》：完整装饰包',
      '完整装饰包将全部装饰包与大师收藏一次打包，收录超过100种物品！',
    ),
    false,
  );
  assert.equal(
    classifyDlcCategory(
      '《DOOM Eternal》：完整装饰包',
      '完整装饰包将全部装饰包与大师收藏一次打包，收录超过100种物品！',
    ),
    'cosmetic',
  );
});

test('V1.3.1 HITMAN Part One -> Upgrade Pack (sub/1230412) and Deluxe Edition (sub/963308) no duplicate DLC', () => {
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
        id: 1230412,
        name: 'HITMAN World of Assassination Upgrade Pack',
        currency: 'CNY',
        priceMinor: 8840,
        initialPriceMinor: 13600,
        discountPercent: 35,
        apps: [
          { id: 1829603, name: 'HITMAN 3 - Berlin' },
          { id: 1829592, name: 'HITMAN 3 Access Pass: HITMAN 2 Standard' },
        ],
      },
      {
        id: 963308,
        name: 'HITMAN World of Assassination Deluxe Edition',
        currency: 'CNY',
        priceMinor: 15120,
        initialPriceMinor: 33600,
        discountPercent: 55,
        apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }],
      },
    ],
    bundles: [
      {
        id: 30335,
        title: 'HITMAN World of Assassination Deluxe Pack DLC',
        bundleData: {
          m_nDiscountPct: 0,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 658086, m_rgIncludedAppIDs: [1829587], m_nBasePriceInCents: 4200, m_nFinalPriceInCents: 2940, m_nFinalPriceWithBundleDiscount: 2940 },
            { m_nPackageID: 658089, m_rgIncludedAppIDs: [1829590], m_nBasePriceInCents: 4200, m_nFinalPriceInCents: 2940, m_nFinalPriceWithBundleDiscount: 2940 },
            { m_nPackageID: 689544, m_rgIncludedAppIDs: [1829591], m_nBasePriceInCents: 4200, m_nFinalPriceInCents: 2940, m_nFinalPriceWithBundleDiscount: 2940 },
          ],
        },
      },
    ],
    allDlcIds: [1829587, 1829590, 1829591],
    loadedDlcs: [
      { appid: 1829587, name: 'HITMAN 3 - Seven Deadly Sins Collection', isFree: false, currency: 'CNY', priceMinor: 2940, initialPriceMinor: 4200, discountPercent: 30, packages: [658086] },
      { appid: 1829590, name: 'HITMAN 3 Access Pass: HITMAN 2 Expansion', shortDescription: 'Story expansion locations', isFree: false, currency: 'CNY', priceMinor: 2940, initialPriceMinor: 4200, discountPercent: 30, packages: [658089] },
      { appid: 1829591, name: 'HITMAN 3 - Deluxe Pack', isFree: false, currency: 'CNY', priceMinor: 2940, initialPriceMinor: 4200, discountPercent: 30, packages: [689544] },
    ],
    nowIso,
  });

  const storyTargets = getGoalTargetIds(game, 'story', []);
  assert.ok(storyTargets.includes('app/1659040'));
  assert.ok(storyTargets.includes('app/1829590'));

  // Unowned: MUST NOT recommend sub/1230412 upgrade pack (requires Part One!)
  const unowned = buildRecommendation(game, 'CN', [], storyTargets, {}, Date.parse(nowIso) + 1000);
  assert.ok(!unowned.primary?.offerIds.includes('sub/1230412'));
  assert.ok(unowned.primary?.offerIds.includes('sub/672746'));

  // Owning Part One: Upgrade Pack sub/1230412 (¥88.40) beats re-buying Full Base sub/672746 (¥95.20)!
  const fromPartOne = buildRecommendation(game, 'CN', ['scope/partial-963307'], ['app/1659040'], {}, Date.parse(nowIso) + 1000);
  assert.equal(fromPartOne.primary?.offerIds[0], 'sub/1230412');
  assert.equal(fromPartOne.primary?.totalMinor, 8840);

  // Owning Deluxe Edition (sub/963308 grants): MUST cover ALL 3 Deluxe Pack DLCs with ¥0 needed!
  const deluxe = game.offers.find((o) => o.id === 'sub/963308');
  assert.ok(deluxe);
  const deluxeOwnedIds = deluxe.grants.map((g) => g.entitlementId);
  const fromDeluxe = buildRecommendation(game, 'CN', deluxeOwnedIds, getGoalTargetIds(game, 'playable', []), {}, Date.parse(nowIso) + 1000);
  assert.equal(fromDeluxe.alreadySatisfied, true);
  assert.equal(fromDeluxe.primary?.totalMinor, 0);
});

test('V1.3.1 DOOM Eternal Ancient Gods packs without base appId are NEVER classified as base or edition presets', () => {
  assert.equal(classifyEditionTier('《DOOM Eternal: The Ancient Gods》扩展包', 'DOOM Eternal', false), 'expansion');
  assert.equal(classifyEditionTier('《DOOM Eternal: The Ancient Gods》第2章', 'DOOM Eternal', false), 'dlc');
  assert.equal(classifyEditionTier('DOOM Eternal Standard Edition', 'DOOM Eternal', true), 'base');

  const nowIso = new Date().toISOString();
  const game = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [
      { id: 235874, name: 'DOOM Eternal Standard Edition', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] },
      { id: 370452, name: 'DOOM Eternal Deluxe Edition', currency: 'CNY', priceMinor: 8547, initialPriceMinor: 25900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }, { id: 1098291, name: 'Expansion Pack' }, { id: 1098292, name: 'Ancient Gods Part One' }, { id: 1098293, name: 'Ancient Gods Part Two' }] },
      { id: 370432, name: '《DOOM Eternal: The Ancient Gods》扩展包', currency: 'CNY', priceMinor: 7630, initialPriceMinor: 10900, discountPercent: 30, apps: [{ id: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack' }, { id: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One' }, { id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' }, { id: 4764470, name: '《DOOM Eternal》：完整装饰包' }] },
      { id: 370438, name: '《DOOM Eternal: The Ancient Gods》第2章', currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, apps: [{ id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' }] },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [
      { appid: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One', shortDescription: '首个战役扩展包', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370435] },
      { appid: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two', shortDescription: '第二个战役扩展包', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370438] },
      { appid: 4764470, name: '《DOOM Eternal》：完整装饰包', shortDescription: '全部装饰包与大师收藏', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [1656790] },
    ],
    nowIso,
  });

  const expPkg = game.offers.find((o) => o.id === 'sub/370432');
  const part2Pkg = game.offers.find((o) => o.id === 'sub/370438');
  assert.equal(expPkg?.editionTier, 'expansion');
  assert.equal(expPkg?.isEditionPreset, false);
  assert.equal(part2Pkg?.editionTier, 'dlc');
  assert.equal(part2Pkg?.isEditionPreset, false);

  // Only Standard and Deluxe should be edition presets!
  const presets = game.offers.filter((o) => o.isEditionPreset).map((o) => o.id);
  assert.deepEqual(presets, ['sub/235874', 'sub/370452']);

  // Recursive wrapper inferred on 1098291 from sub/370432 package evidence
  const wrapper = game.entitlements.find((e) => e.id === 'app/1098291');
  assert.ok(wrapper?.includes?.includes('app/1098292'));
  assert.ok(wrapper?.includes?.includes('app/1098293'));
});

test('V1.3.1 Borderlands 3 bundle/94516 reveals true identity from description and marks complete bundle estimated', () => {
  const nowIso = new Date().toISOString();
  const game = buildDynamicGameRecord({
    appId: 397540,
    name: '无主之地3',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/397540/header.jpg',
    packages: [
      { id: 76737, name: 'Borderlands 3', currency: 'CNY', priceMinor: 1990, initialPriceMinor: 19900, discountPercent: 90, apps: [{ id: 397540, name: '无主之地3' }] },
    ],
    bundles: [
      {
        id: 94516,
        title: '无主之地：潘多拉魔盒典藏版',
        description: '关于此捆绑包 《无主之地3：终极版》是至臻完美的《无主之地3》版本。它包含好评满满的主游戏和全部6个内容DLC',
        bundleData: {
          m_nDiscountPct: 49,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 1015 },
            { m_nPackageID: 1905373, m_rgIncludedAppIDs: [1233062], m_nBasePriceInCents: 16950, m_nFinalPriceInCents: 5085, m_nFinalPriceWithBundleDiscount: 2739 },
          ],
        },
      },
    ],
    allDlcIds: [1233062],
    loadedDlcs: [
      { appid: 1233062, name: 'Borderlands 3: Season Pass', shortDescription: 'four story campaign add-ons with new missions', isFree: false, currency: 'CNY', priceMinor: 5085, initialPriceMinor: 16950, discountPercent: 70, packages: [] },
    ],
    nowIso,
  });

  const bun = game.offers.find((o) => o.id === 'bundle/94516');
  assert.ok(bun?.nameZh.includes('无主之地3：终极版'));
  assert.ok(bun?.nameZh.includes('Steam 标题：无主之地：潘多拉魔盒典藏版'));
  assert.equal(bun?.prices.CN?.isEstimated, true);
  assert.equal(game.dataTrust, 'estimated');

  // Story goal MUST include Season Pass 1 because its description confirms four story campaign add-ons!
  const storyTargets = getGoalTargetIds(game, 'story', []);
  assert.ok(storyTargets.includes('app/1233062'));

  const rec = buildRecommendation(game, 'CN', [], storyTargets, {}, Date.parse(nowIso) + 1000);
  assert.equal(rec.primary?.usesEstimatedPrice, true);
  assert.ok(rec.primary?.isOptimalLabel.includes('估算'));
});

test('V1.3.1 Data trust engine flags incomplete editions and unpriced story DLCs as partial (never claims guaranteed lowest)', () => {
  const nowIso = new Date().toISOString();
  const w3 = buildDynamicGameRecord({
    appId: 292030,
    name: '巫师3：狂猎 — 重制版',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/292030/header.jpg',
    packages: [
      { id: 68476, name: 'The Witcher 3: Wild Hunt — Remastered', currency: 'CNY', priceMinor: 7960, initialPriceMinor: 19900, discountPercent: 60, apps: [{ id: 292030, name: '巫师3：狂猎 — 重制版' }] },
    ],
    bundles: [],
    allDlcIds: [5006530],
    loadedDlcs: [
      { appid: 5006530, name: '巫师3: 狂猎 — 旧时曲', shortDescription: '全新资料片，探索全新的区域、任务和人物', isFree: false, currency: null, priceMinor: null, initialPriceMinor: null, discountPercent: 0, packages: [] },
    ],
    nowIso,
  });

  assert.equal(w3.dataTrust, 'partial');
  assert.ok(w3.unknownContents?.some((u) => u.includes('旧时曲')));

  // Owning base still MUST NOT claim "已覆盖全部剧情"!
  const report = buildRecommendation(w3, 'CN', ['app/292030'], getGoalTargetIds(w3, 'story', []), {}, Date.parse(nowIso) + 1000);
  assert.equal(report.hasIncompleteCoverage, true);
  assert.equal(report.primary, null); // unpriced story DLC cannot be silently ignored!
});

test('V1.3.1 audit-found generic fixes: bundle title entities/collections, upgrade requires base, + Season Pass tier, cosmetic wrapper leak', () => {
  const nowIso = new Date().toISOString();

  // 1) Collection bundle description naming single game must NOT overwrite "Arkane合集"; &amp; must decode!
  const arkane = buildDynamicGameRecord({
    appId: 1252330,
    name: 'DEATHLOOP',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1252330/header.jpg',
    packages: [
      { id: 1001, name: 'DEATHLOOP', currency: 'CNY', priceMinor: 19900, initialPriceMinor: 19900, discountPercent: 0, apps: [{ id: 1252330, name: 'DEATHLOOP' }] },
    ],
    bundles: [
      {
        id: 15587,
        title: 'Arkane合集 &amp; Extras',
        description: '关于此捆绑包 《DEATHLOOP》是一款次世代第一人称射击游戏',
        bundleData: {
          m_nDiscountPct: 20,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 1001, m_rgIncludedAppIDs: [1252330], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 19900, m_nFinalPriceWithBundleDiscount: 15920 },
            { m_nPackageID: 1002, m_rgIncludedAppIDs: [403640], m_nBasePriceInCents: 9900, m_nFinalPriceInCents: 9900, m_nFinalPriceWithBundleDiscount: 7920 },
          ],
        },
      },
    ],
    allDlcIds: [],
    loadedDlcs: [],
    nowIso,
  });
  const bun = arkane.offers.find((o) => o.id === 'bundle/15587');
  assert.equal(bun?.nameZh, 'Arkane合集 & Extras');

  // 2) Upgrade kit NOT granting base MUST require baseEntitlementId!
  const starfield = buildDynamicGameRecord({
    appId: 1716740,
    name: 'Starfield',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1716740/header.jpg',
    packages: [
      { id: 863878, name: 'Starfield Digital Premium Edition Upgrade', currency: 'CNY', priceMinor: 11800, initialPriceMinor: 11800, discountPercent: 0, apps: [{ id: 2401180, name: 'Starfield Upgrade' }] },
    ],
    bundles: [],
    allDlcIds: [2401180],
    loadedDlcs: [],
    nowIso,
  });
  const upg = starfield.offers.find((o) => o.id === 'sub/863878');
  assert.equal(upg?.editionTier, 'upgrade');
  assert.deepEqual(upg?.requires, ['app/1716740']);

  // 3) "Base + Season Pass" package MUST classify as 'deluxe', not plain 'base'!
  assert.equal(classifyEditionTier('Borderlands: The Pre-Sequel + Season Pass', 'Borderlands: The Pre-Sequel', true), 'deluxe');

  // 4) Wrapper expansion pack including a cosmetic pack MUST NOT leak cosmetic into story/playable targets!
  const doom = buildDynamicGameRecord({
    appId: 782330,
    name: 'DOOM Eternal',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/782330/header.jpg',
    packages: [
      { id: 235874, name: 'DOOM Eternal Standard Edition', currency: 'CNY', priceMinor: 5247, initialPriceMinor: 15900, discountPercent: 67, apps: [{ id: 782330, name: 'DOOM Eternal' }] },
      { id: 370432, name: '《DOOM Eternal: The Ancient Gods》扩展包', currency: 'CNY', priceMinor: 7630, initialPriceMinor: 10900, discountPercent: 30, apps: [{ id: 1098291, name: 'Expansion Pack' }, { id: 1098292, name: 'Part One' }, { id: 1098293, name: 'Part Two' }, { id: 4764470, name: '《DOOM Eternal》：完整装饰包' }] },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [
      { appid: 1098292, name: 'Part One', shortDescription: '首个战役扩展包', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370435] },
      { appid: 1098293, name: 'Part Two', shortDescription: '第二个战役扩展包', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370438] },
      { appid: 4764470, name: '《DOOM Eternal》：完整装饰包', shortDescription: '全部装饰包与大师收藏', isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [1656790] },
    ],
    nowIso,
  });
  const storyT = getGoalTargetIds(doom, 'story', []);
  const playT = getGoalTargetIds(doom, 'playable', []);
  const allT = getGoalTargetIds(doom, 'all_dlc', []);
  assert.ok(!storyT.includes('app/4764470'));
  assert.ok(!playT.includes('app/4764470'));
  assert.ok(allT.includes('app/4764470'));

  // 5) Season Pass / Story Expansion Pass discovered ONLY via package.apps[] (no loadedDlc desc yet) MUST set containsStory=true!
  const sow = buildDynamicGameRecord({
    appId: 356190,
    name: 'Middle-earth: Shadow of War',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/356190/header.jpg',
    packages: [
      { id: 2001, name: 'Middle-earth: Shadow of War Definitive Edition', currency: 'CNY', priceMinor: 3900, initialPriceMinor: 19500, discountPercent: 80, apps: [{ id: 356190, name: 'Middle-earth: Shadow of War' }, { id: 784070, name: 'Middle-earth: Shadow of War Story Expansion Pass' }] },
    ],
    bundles: [],
    allDlcIds: [784070],
    loadedDlcs: [],
    nowIso,
  });
  const passEnt = sow.entitlements.find((e) => e.id === 'app/784070');
  assert.equal(passEnt?.category, 'season_pass');
  assert.equal(passEnt?.containsStory, true);
  assert.ok(getGoalTargetIds(sow, 'story', []).includes('app/784070'));
});

test('V1.3.1 rework: empty apps packages never grant or require base game and mark data partial', () => {
  const nowIso = '2026-12-26T19:00:00Z';
  const game = buildDynamicGameRecord({
    appId: 900001,
    name: 'Synthetic Empty Package Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900001/header.jpg',
    packages: [
      { id: 10001, name: 'Standard Edition', currency: 'CNY', priceMinor: 19800, initialPriceMinor: 19800, discountPercent: 0, apps: [{ id: 900001, name: 'Synthetic Empty Package Game' }] },
      // Cheaper than standard, empty apps[] — MUST NOT grant base, MUST NOT require base, MUST NOT win!
      { id: 10002, name: 'Mystery Package A', currency: 'CNY', priceMinor: 9900, initialPriceMinor: 9900, discountPercent: 0, apps: [] },
      { id: 10003, name: 'Mystery Upgrade Pack', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [] },
    ],
    bundles: [],
    allDlcIds: [],
    loadedDlcs: [],
    nowIso,
  });

  const basePkg = game.offers.find((o) => o.id === 'sub/10001');
  assert.equal(basePkg?.contentsIncomplete, false);
  assert.equal(basePkg?.isEditionPreset, true);
  assert.deepEqual(basePkg?.grants.map((g) => g.entitlementId), ['app/900001']);

  const mystery = game.offers.find((o) => o.id === 'sub/10002');
  assert.ok(mystery);
  assert.deepEqual(mystery.grants, []);
  assert.deepEqual(mystery.requires, []);
  assert.equal(mystery.contentsIncomplete, true);
  assert.equal(mystery.isEditionPreset, false);
  assert.equal(mystery.editionTier, undefined);

  const mysteryUpgrade = game.offers.find((o) => o.id === 'sub/10003');
  assert.ok(mysteryUpgrade);
  assert.deepEqual(mysteryUpgrade.grants, []);
  assert.deepEqual(mysteryUpgrade.requires, []);
  assert.equal(mysteryUpgrade.contentsIncomplete, true);
  assert.equal(mysteryUpgrade.isEditionPreset, false);
  assert.equal(mysteryUpgrade.editionTier, 'upgrade');

  assert.equal(game.dataTrust, 'partial');
  assert.ok(game.unknownContents?.some((u) => u.includes('sub/10002')));
  assert.ok(game.unknownContents?.some((u) => u.includes('sub/10003')));

  const rec = buildRecommendation(game, 'CN', [], ['app/900001'], {}, Date.parse(nowIso) + 1000);
  assert.deepEqual(rec.primary?.offerIds, ['sub/10001']);
  assert.equal(rec.primary?.totalMinor, 19800);
  assert.equal(rec.hasIncompleteCoverage, true);
  assert.ok(!rec.primary?.isOptimalLabel.includes('已核实方案中最低'));

  // Positive check: zero empty-apps packages -> complete dataTrust
  const clean = buildDynamicGameRecord({
    appId: 900001,
    name: 'Synthetic Clean Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900001/header.jpg',
    packages: [
      { id: 10001, name: 'Standard Edition', currency: 'CNY', priceMinor: 19800, initialPriceMinor: 19800, discountPercent: 0, apps: [{ id: 900001, name: 'Synthetic Clean Game' }] },
    ],
    bundles: [],
    allDlcIds: [],
    loadedDlcs: [],
    nowIso,
  });
  assert.equal(clean.dataTrust, 'complete');
  const cleanRec = buildRecommendation(clean, 'CN', [], ['app/900001'], {}, Date.parse(nowIso) + 1000);
  assert.equal(cleanRec.hasIncompleteCoverage, false);
  assert.ok(cleanRec.primary?.isOptimalLabel.includes('已核实方案中最低'));
});

test('V1.3.1 rework: bundle missing price, wrong price, missing app, or unverified zero never uses subtotal or wins', () => {
  const nowIso = '2026-12-26T19:00:00Z';
  const game = buildDynamicGameRecord({
    appId: 900010,
    name: 'Synthetic Bundle Integrity Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900010/header.jpg',
    packages: [
      { id: 20001, name: 'Base Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 900010, name: 'Synthetic Bundle Integrity Game' }] },
    ],
    bundles: [
      {
        id: 30001,
        title: 'Broken Missing Price Together',
        bundleData: {
          m_nDiscountPct: 10,
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 20001, m_rgIncludedAppIDs: [900010], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 5000 },
            { m_nPackageID: 20002, m_rgIncludedAppIDs: [900011], m_nBasePriceInCents: 8000, m_nFinalPriceInCents: 8000, m_nFinalPriceWithBundleDiscount: Number.NaN },
          ],
        },
      },
      {
        id: 30002,
        title: 'Broken Missing App Complete',
        bundleData: {
          m_nDiscountPct: 10,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 20001, m_rgIncludedAppIDs: [900010], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 4000 },
            { m_nPackageID: 20003, m_rgIncludedAppIDs: [], m_nBasePriceInCents: 8000, m_nFinalPriceInCents: 8000, m_nFinalPriceWithBundleDiscount: 7200 },
          ],
        },
      },
      {
        id: 30003,
        title: 'Broken Wrong Price Together',
        bundleData: {
          m_nDiscountPct: 10,
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 20001, m_rgIncludedAppIDs: [900010], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 4500 },
            { m_nPackageID: 20002, m_rgIncludedAppIDs: [900011], m_nBasePriceInCents: 5000, m_nFinalPriceInCents: 5000, m_nFinalPriceWithBundleDiscount: 6000 },
          ],
        },
      },
      {
        id: 30004,
        title: 'Broken Unverified Zero Together',
        bundleData: {
          m_nDiscountPct: 0,
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 20001, m_rgIncludedAppIDs: [900010], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 4200 },
            { m_nPackageID: 20002, m_rgIncludedAppIDs: [900011], m_nBasePriceInCents: 0, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
      {
        id: 30005,
        title: 'Valid Bundle With Verified Free DLC',
        bundleData: {
          m_nDiscountPct: 0,
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 20001, m_rgIncludedAppIDs: [900010], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 9500 },
            { m_nPackageID: 20004, m_rgIncludedAppIDs: [900012], m_nBasePriceInCents: 0, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
    ],
    allDlcIds: [900011, 900012],
    loadedDlcs: [
      { appid: 900011, name: 'Story DLC A', shortDescription: 'new story campaign', isFree: false, currency: 'CNY', priceMinor: 8000, initialPriceMinor: 8000, discountPercent: 0, packages: [20002] },
      { appid: 900012, name: 'Free Bonus DLC', isFree: true, currency: null, priceMinor: null, initialPriceMinor: null, discountPercent: 0, packages: [20004] },
    ],
    nowIso,
  });

  for (const badId of ['bundle/30001', 'bundle/30002', 'bundle/30003', 'bundle/30004']) {
    const o = game.offers.find((x) => x.id === badId);
    assert.ok(o, badId);
    assert.equal(o.prices.CN?.priceMinor, null, `${badId} must not use subtotal or unverified zero`);
    assert.equal(o.prices.CN?.completeItems, undefined, `${badId} must not emit partial completeItems`);
  }
  assert.equal(game.offers.find((x) => x.id === 'bundle/30002')?.contentsIncomplete, true);

  const good = game.offers.find((x) => x.id === 'bundle/30005');
  assert.equal(good?.prices.CN?.priceMinor, 9500);

  assert.equal(game.dataTrust, 'partial');
  const rec = buildRecommendation(game, 'CN', [], ['app/900010', 'app/900011'], {}, Date.parse(nowIso) + 1000);
  assert.deepEqual(rec.primary?.offerIds, ['bundle/30005', 'sub/20002']);
  assert.equal(rec.primary?.totalMinor, 17500);
  assert.equal(rec.hasIncompleteCoverage, true);
  assert.ok(!rec.primary?.isOptimalLabel.includes('已核实方案中最低'));

  // Direct recommend.ts defense: partial completeItems omitting a granted entitlement must not quote
  const tampered = structuredClone(game);
  tampered.dataTrust = 'complete';
  tampered.unknownContents = [];
  tampered.offers = [
    {
      id: 'bundle/99999',
      entityKind: 'bundle',
      steamId: 99999,
      nameZh: 'Tampered Partial Complete Bundle',
      nameEn: 'Tampered Partial Complete Bundle',
      offerKind: 'complete',
      grants: [
        { entitlementId: 'app/900010', evidence: { sourceUrl: 'https://store.steampowered.com/bundle/99999/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: false } },
        { entitlementId: 'app/900011', evidence: { sourceUrl: 'https://store.steampowered.com/bundle/99999/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: false } },
      ],
      requires: [],
      storeUrl: 'https://store.steampowered.com/bundle/99999/',
      prices: {
        CN: {
          region: 'CN',
          currency: 'CNY',
          priceMinor: 4000,
          sourceUrl: 'https://store.steampowered.com/bundle/99999/',
          sourceLabel: 'test',
          fetchedAt: nowIso,
          validUntil: '2027-01-01T00:00:00Z',
          purchasable: true,
          isEstimated: true,
          completeItems: [{ packageId: 20001, entitlementIds: ['app/900010'], priceMinor: 4000, basePriceMinor: 10000, finalPriceMinor: 10000 }],
        },
      },
    },
  ];
  const tamperedRec = buildRecommendation(tampered, 'CN', [], ['app/900010', 'app/900011'], {}, Date.parse(nowIso) + 1000);
  assert.equal(tamperedRec.primary, null);
  assert.equal(tamperedRec.hasIncompleteCoverage, true);
  assert.ok(tamperedRec.warnings.some((w) => w.reason === 'missing_complete_quote'));
});

test('V1.3.1 rework: cross-game mini-bundles (sub and bundle) never leak sibling games into goals', () => {
  const nowIso = '2026-12-26T19:00:00Z';
  const game = buildDynamicGameRecord({
    appId: 900020,
    name: 'Game Alpha',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900020/header.jpg',
    packages: [
      { id: 40001, name: 'Game Alpha', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 900020, name: 'Game Alpha' }] },
      { id: 40002, name: 'Game Alpha + Game Beta Twin Pack', currency: 'CNY', priceMinor: 15000, initialPriceMinor: 20000, discountPercent: 25, apps: [{ id: 900020, name: 'Game Alpha' }, { id: 900021, name: 'Game Beta: Story Mode' }] },
    ],
    bundles: [
      {
        id: 41001,
        title: 'Game Alpha & Game Gamma Double Pack',
        bundleData: {
          m_nDiscountPct: 20,
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 40001, m_rgIncludedAppIDs: [900020], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 8000 },
            { m_nPackageID: 49999, m_rgIncludedAppIDs: [900022], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 8000 },
          ],
        },
      },
    ],
    allDlcIds: [],
    loadedDlcs: [],
    nowIso,
  });

  const twin = game.offers.find((o) => o.id === 'sub/40002');
  assert.equal(twin?.editionTier, 'collection');
  assert.equal(twin?.isEditionPreset, false);

  const dbl = game.offers.find((o) => o.id === 'bundle/41001');
  assert.equal(dbl?.editionTier, 'collection');

  const beta = game.entitlements.find((e) => e.id === 'app/900021');
  const gamma = game.entitlements.find((e) => e.id === 'app/900022');
  assert.equal(beta?.isCrossGame, true);
  assert.equal(beta?.category, 'base');
  assert.equal(beta?.parentAppId, undefined);
  assert.equal(gamma?.isCrossGame, true);
  assert.equal(gamma?.parentAppId, undefined);

  for (const goal of ['story', 'playable', 'all_dlc']) {
    const targets = getGoalTargetIds(game, goal, []);
    assert.deepEqual(targets, ['app/900020']);
  }
});

test('V1.3.1 rework: upgrade pack without verified requires flags partial, wrapper ignores cross-game, and DLC batch upgrades Season Pass containsStory', () => {
  const nowIso = '2026-12-26T19:00:00Z';
  const game = buildDynamicGameRecord({
    appId: 900030,
    name: 'Synthetic Wrapper Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900030/header.jpg',
    packages: [
      { id: 50001, name: 'Synthetic Wrapper Game', currency: 'CNY', priceMinor: 12000, initialPriceMinor: 12000, discountPercent: 0, apps: [{ id: 900030, name: 'Synthetic Wrapper Game' }] },
      { id: 50002, name: 'Synthetic Wrapper Game Deluxe Upgrade', currency: 'CNY', priceMinor: 6000, initialPriceMinor: 6000, discountPercent: 0, apps: [{ id: 900030, name: 'Synthetic Wrapper Game' }, { id: 900031, name: 'Season Pass' }] },
      // Pure pass package containing a title-recognized story DLC ('Episode Alpha')
      { id: 50003, name: 'Synthetic Wrapper Game Season Pass', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 900031, name: 'Season Pass' }, { id: 900032, name: 'Episode Alpha' }] },
      { id: 50004, name: 'External Pass Pack', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 900090, name: 'Other Game Season Pass' }, { id: 900091, name: 'Other Game DLC' }] },
    ],
    bundles: [],
    allDlcIds: [900031, 900032],
    loadedDlcs: [],
    nowIso,
  });

  const upg = game.offers.find((o) => o.id === 'sub/50002');
  assert.equal(upg?.editionTier, 'upgrade');
  assert.equal(upg?.contentsIncomplete, true);
  assert.equal(game.dataTrust, 'partial');

  // Cross-game wrapper MUST NOT mutate into season_pass of this game
  const extPass = game.entitlements.find((e) => e.id === 'app/900090');
  assert.equal(extPass?.isCrossGame, true);
  assert.equal(extPass?.includes, undefined);

  // Positive title-recognition check: 'Episode Alpha' already matches story by title,
  // so Season Pass containsStory is immediately true inside the pure pass package.
  assert.equal(game.entitlements.find((e) => e.id === 'app/900032')?.category, 'story');
  assert.equal(game.entitlements.find((e) => e.id === 'app/900031')?.containsStory, true);

  // Independent neutral-title DLC case: before fetching shortDescription, containsStory MUST be undefined;
  // after mergeDlcBatchIntoGame supplies a story description, category becomes 'story' and containsStory becomes true!
  const neutralGame = buildDynamicGameRecord({
    appId: 900040,
    name: 'Neutral Wrapper Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900040/header.jpg',
    packages: [
      { id: 51001, name: 'Neutral Wrapper Game', currency: 'CNY', priceMinor: 12000, initialPriceMinor: 12000, discountPercent: 0, apps: [{ id: 900040, name: 'Neutral Wrapper Game' }] },
      { id: 51002, name: 'Neutral Wrapper Game Season Pass', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 900041, name: 'Season Pass' }, { id: 900042, name: 'Module Alpha' }] },
    ],
    bundles: [],
    allDlcIds: [900041, 900042],
    loadedDlcs: [],
    nowIso,
  });
  assert.equal(neutralGame.entitlements.find((e) => e.id === 'app/900042')?.category, 'gameplay');
  assert.equal(neutralGame.entitlements.find((e) => e.id === 'app/900041')?.containsStory, undefined);
  const merged = mergeDlcBatchIntoGame(
    neutralGame,
    [
      {
        appid: 900042,
        name: 'Module Alpha',
        shortDescription: '全新的剧情扩展与故事单元',
        isFree: false,
        currency: 'CNY',
        priceMinor: 3000,
        initialPriceMinor: 3000,
        discountPercent: 0,
        packages: [51010],
      },
    ],
    'CN',
    nowIso,
  );
  assert.equal(merged.entitlements.find((e) => e.id === 'app/900042')?.category, 'story');
  assert.equal(merged.entitlements.find((e) => e.id === 'app/900041')?.containsStory, true);

  // Negative co-sale check: "Season Pass Bundle" or "Season Pass + Bonus DLC" is co-sale,
  // NOT verified proof that Season Pass itself includes the co-sold DLC!
  const cosaleGame = buildDynamicGameRecord({
    appId: 900050,
    name: 'CoSale Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900050/header.jpg',
    packages: [
      { id: 52001, name: 'CoSale Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 900050, name: 'CoSale Game' }] },
      { id: 52002, name: 'Season Pass Bundle', currency: 'CNY', priceMinor: 7000, initialPriceMinor: 7000, discountPercent: 0, apps: [{ id: 900051, name: 'Season Pass' }, { id: 900052, name: 'Bonus Mission Pack' }] },
      { id: 52003, name: 'Season Pass + Extra Pack', currency: 'CNY', priceMinor: 7500, initialPriceMinor: 7500, discountPercent: 0, apps: [{ id: 900051, name: 'Season Pass' }, { id: 900053, name: 'Extra Pack' }] },
    ],
    bundles: [],
    allDlcIds: [900051, 900052, 900053],
    loadedDlcs: [],
    nowIso,
  });
  assert.equal(cosaleGame.entitlements.find((e) => e.id === 'app/900051')?.includes, undefined);
});

test('V1.3.1 rework: verifiedPatches never fabricate/backfill timestamps or fake humanVerified, and sub/963308 keeps uncertainty', () => {
  const nowMs = Date.now();
  for (const [appIdStr, patch] of Object.entries(VERIFIED_GAME_PATCHES)) {
    for (const [subIdStr, ov] of Object.entries(patch.packageOverrides ?? {})) {
      if (ov.evidence.verifiedAt === '') {
        assert.ok(
          ov.evidence.note?.includes('2026-12-27T00:00:00Z'),
          `${appIdStr} sub/${subIdStr} unverified entry must preserve original recorded timestamp provenance`,
        );
      } else {
        const ts = Date.parse(ov.evidence.verifiedAt);
        assert.ok(Number.isFinite(ts), `${appIdStr} sub/${subIdStr} verifiedAt must be valid ISO`);
        assert.ok(ts <= nowMs, `${appIdStr} sub/${subIdStr} verifiedAt must not be in the future`);
      }
      assert.equal(ov.evidence.humanVerified, false, `${appIdStr} sub/${subIdStr} must remain humanVerified=false until confirmed`);
    }
  }

  // Parser must propagate patch.evidence.humanVerified=false, preserve bundle/30335 provenance,
  // and mark dataTrust='partial' so user conclusions never claim definite ownership/lowest/duplicate.
  const hitman = buildDynamicGameRecord({
    appId: 1659040,
    name: 'HITMAN World of Assassination',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1659040/header.jpg',
    packages: [
      { id: 963307, name: 'HITMAN World of Assassination Part One', currency: 'CNY', priceMinor: 1080, initialPriceMinor: 10800, discountPercent: 90, apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }] },
      { id: 963308, name: 'HITMAN World of Assassination Deluxe Edition', currency: 'CNY', priceMinor: 9000, initialPriceMinor: 33600, discountPercent: 73, apps: [{ id: 1659040, name: 'HITMAN World of Assassination' }] },
      { id: 1230412, name: 'HITMAN World of Assassination Upgrade Pack', currency: 'CNY', priceMinor: 8840, initialPriceMinor: 13600, discountPercent: 35, apps: [{ id: 1829603, name: 'HITMAN 3 - Berlin' }] },
    ],
    bundles: [],
    allDlcIds: [1829587, 1829590, 1829591],
    loadedDlcs: [],
    nowIso: '2026-12-26T19:00:00Z',
  });
  for (const subId of ['sub/963307', 'sub/963308', 'sub/1230412']) {
    const offer = hitman.offers.find((o) => o.id === subId);
    assert.ok(offer);
    for (const g of offer.grants) {
      assert.equal(g.evidence.humanVerified, false, `${subId} grant ${g.entitlementId} must not force humanVerified=true`);
    }
  }
  const deluxe = hitman.offers.find((o) => o.id === 'sub/963308');
  assert.equal(deluxe?.contentsIncomplete, false);
  assert.equal(hitman.dataTrust, 'partial');
  assert.ok(hitman.unknownContents?.some((u) => u.includes('sub/963308')));
  assert.ok(hitman.caveats.some((c) => c.includes('bundle/30335')));

  // Unowned cheapest Deluxe MUST NOT claim '已核实方案中最低'
  const recUnowned = buildRecommendation(hitman, 'CN', [], ['app/1659040'], {}, Date.parse('2026-12-26T19:01:00Z'));
  assert.equal(recUnowned.hasIncompleteCoverage, true);
  assert.ok(!recUnowned.primary?.isOptimalLabel.includes('已核实方案中最低'));

  // Owning Deluxe provisional grants MUST NOT tell user to re-buy, nor claim '已拥有目标内容'
  const recDeluxeOwned = buildRecommendation(
    hitman,
    'CN',
    deluxe.grants.map((g) => g.entitlementId),
    getGoalTargetIds(hitman, 'playable', []),
    {},
    Date.parse('2026-12-26T19:01:00Z'),
  );
  assert.equal(recDeluxeOwned.alreadySatisfied, true);
  assert.equal(recDeluxeOwned.primary?.totalMinor, 0);
  assert.equal(recDeluxeOwned.hasIncompleteCoverage, true);
  assert.equal(recDeluxeOwned.primary?.label, '已知项已齐');
  assert.equal(recDeluxeOwned.primary?.isOptimalLabel, '含未核实内容');
});
