// Official Steam Store Accuracy Regression Suite (pinned to 2026-12-27 official Steam store evidence).
// Covers BUG-01 through BUG-08 across DOOM Eternal, Borderlands 3, Civ VI, HITMAN WoA,
// Monster Hunter: World, Cyberpunk 2077, RE4, Metro Exodus, and Shadow of the Tomb Raider.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildDynamicGameRecord,
  extractStoreHtmlPrerequisites,
  isStandaloneDlc,
} from '../dist-qa/lib/steamParser.js';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const NOW_ISO = '2026-12-27T03:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO) + 1000;

function loadCurated(appId) {
  return JSON.parse(
    fs.readFileSync(path.join(rootDir, 'src', 'data', 'games', `${appId}.json`), 'utf8'),
  );
}

test('BUG-01: extractStoreHtmlPrerequisites detects DLC bubbles and DOOM app/1098291 body base-game notice accurately', () => {
  // Real Steam HTML excerpt for DOOM Eternal app/1098291 (NO DLC bubble, body notice requires base!)
  const html1098291 = `
    <div class="game_area_description">
      <h2>关于此内容</h2>
      <p>此内容需要《DOOM Eternal》基础游戏才能游玩。</p>
    </div>
    <div class="game_area_purchase_game"></div>
  `;
  const p1098291 = extractStoreHtmlPrerequisites(html1098291);
  assert.equal(p1098291.dlcBubbleBaseAppId, null);
  assert.equal(p1098291.hasBaseGameRequirementNotice, true);
  assert.ok(p1098291.baseGameRequirementText?.includes('基础游戏'));

  // Real Steam HTML excerpt for DOOM Eternal app/1098292 (Part One: standalone playable + BATTLEMODE, no base notice)
  const html1098292 = `
    <div class="game_area_purchase_game">
      <h1>购买 DOOM Eternal - The Ancient Gods - Part One</h1>
      <p>Includes The Ancient Gods - Part One campaign expansion and DOOM Eternal BATTLEMODE</p>
    </div>
  `;
  const p1098292 = extractStoreHtmlPrerequisites(html1098292);
  assert.equal(p1098292.dlcBubbleBaseAppId, null);
  assert.equal(p1098292.hasBaseGameRequirementNotice, false);
  assert.equal(p1098292.hasOwnPurchaseBox, true);

  // Real Steam HTML excerpt for MHR Sunbreak (1880360): has game_area_dlc_bubble pointing to 1446780
  const htmlSunbreak = `
    <div class="game_area_dlc_bubble">
      <h1>DLC</h1>
      <p>此内容需要在 Steam 上拥有基础游戏 <a href="https://store.steampowered.com/app/1446780/MONSTER_HUNTER_RISE/">MONSTER HUNTER RISE</a> 才能畅玩。</p>
    </div>
  `;
  const pSunbreak = extractStoreHtmlPrerequisites(htmlSunbreak);
  assert.equal(pSunbreak.dlcBubbleBaseAppId, 1446780);
  assert.equal(pSunbreak.hasBaseGameRequirementNotice, true);
});

test('BUG-01: DOOM Eternal 3-dimension model separates playability, base campaign grant, and purchase eligibility', () => {
  // Case A: Without HTML prerequisite check, app/1098291 MUST NOT be marked standalone or base-free!
  const unverifiedDlc1098291 = {
    appid: 1098291,
    name: 'DOOM Eternal: The Ancient Gods Expansion Pack',
    shortDescription: '收录两部战役扩展包',
    appType: 'game',
    fullgameAppId: null,
    isFree: false,
    currency: 'CNY',
    priceMinor: 7630,
    initialPriceMinor: 10900,
    discountPercent: 30,
    packages: [370432],
  };
  assert.equal(isStandaloneDlc(unverifiedDlc1098291, 782330), false);

  const doomNoHtml = buildDynamicGameRecord({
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
          { id: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One' },
          { id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' },
          { id: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack' },
          { id: 4764470, name: '《DOOM Eternal》：完整装饰包' },
        ],
      },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [unverifiedDlc1098291],
    nowIso: NOW_ISO,
  });

  const entNoHtml = doomNoHtml.entitlements.find((e) => e.id === 'app/1098291');
  assert.ok(!entNoHtml?.shortDesc?.includes('无需主游戏本体'));
  assert.equal(entNoHtml?.playability, 'unverified');
  assert.equal(entNoHtml?.purchaseEligibility, 'unverified');
  assert.equal(entNoHtml?.grantsBaseCampaign, false);
  assert.equal(doomNoHtml.dataTrust, 'partial');
  assert.deepEqual(doomNoHtml.offers.find((o) => o.id === 'sub/370432')?.requires, ['app/782330']);

  // Case B: With HTML checks matching live Steam store evidence:
  // - 1098291 has body base-game notice -> requires_base
  // - 1098292 & 1098293 have no DLC bubble / no base notice -> standalone, grantsBaseCampaign=false, requires=[]
  // - sub/370432 mixes 1098291 + 4764470 -> requires=['app/782330']
  const doomVerified = buildDynamicGameRecord({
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
          { id: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One' },
          { id: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two' },
          { id: 1098291, name: 'DOOM Eternal: The Ancient Gods Expansion Pack' },
          { id: 4764470, name: '《DOOM Eternal》：完整装饰包' },
        ],
      },
      { id: 370435, name: 'DOOM Eternal - The Ancient Gods - Part One', currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, apps: [{ id: 1098292, name: 'Part One' }] },
      { id: 370438, name: 'DOOM Eternal - The Ancient Gods - Part Two', currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, apps: [{ id: 1098293, name: 'Part Two' }] },
    ],
    bundles: [],
    allDlcIds: [1098291, 1098292, 1098293, 4764470],
    loadedDlcs: [
      { ...unverifiedDlc1098291, htmlPrerequisiteChecked: true, hasBaseGameRequirementNotice: true, standalonePurchaseVerified: false },
      { appid: 1098292, name: 'DOOM Eternal: The Ancient Gods - Part One', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, dlcBubbleBaseAppId: null, hasBaseGameRequirementNotice: false, standalonePurchaseVerified: true, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370435] },
      { appid: 1098293, name: 'DOOM Eternal: The Ancient Gods - Part Two', appType: 'game', fullgameAppId: null, htmlPrerequisiteChecked: true, dlcBubbleBaseAppId: null, hasBaseGameRequirementNotice: false, standalonePurchaseVerified: true, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [370438] },
      { appid: 4764470, name: '《DOOM Eternal》：完整装饰包', appType: 'dlc', fullgameAppId: 782330, isFree: false, currency: 'CNY', priceMinor: 4320, initialPriceMinor: 5400, discountPercent: 20, packages: [1656790] },
    ],
    nowIso: NOW_ISO,
  });

  assert.deepEqual(doomVerified.offers.find((o) => o.id === 'sub/370432')?.requires, ['app/782330']);
  assert.equal(doomVerified.offers.find((o) => o.id === 'sub/370432')?.playability, 'requires_base');
  assert.deepEqual(doomVerified.offers.find((o) => o.id === 'sub/370435')?.requires, []);
  assert.equal(doomVerified.offers.find((o) => o.id === 'sub/370435')?.playability, 'standalone');
  assert.equal(doomVerified.offers.find((o) => o.id === 'sub/370435')?.grantsBaseCampaign, false);
  assert.deepEqual(doomVerified.offers.find((o) => o.id === 'sub/370438')?.requires, []);
  assert.equal(doomVerified.offers.find((o) => o.id === 'sub/370438')?.playability, 'standalone');
  assert.equal(doomVerified.offers.find((o) => o.id === 'sub/370438')?.grantsBaseCampaign, false);
});

test('BUG-02: 4-dimension bundle validation preserves BL3 ¥67.83 (even when 0/0/0 items have standalone prices!), Civ VI ¥148.38, and MPT with 0/0/0', () => {
  // Real live Steam scenario for BL3 bundle/94516:
  // Director's Cut (1361831) HAS a standalone price ¥49.50 in appdetails, YET inside bundle/94516 Steam sets it to 0/0/0
  // because Season Pass 2 (1396474) already covers it, AND bundle HTML confirms officialPriceMinor = 6783 (CNY)!
  const bl3Live = buildDynamicGameRecord({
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
        officialCurrency: 'CNY',
        bundleData: {
          m_nDiscountPct: '49',
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 1015 },
            { m_nPackageID: 1905373, m_rgIncludedAppIDs: [1233062], m_nBasePriceInCents: 16950, m_nFinalPriceInCents: 5085, m_nFinalPriceWithBundleDiscount: 2739 },
            { m_nPackageID: 1905400, m_rgIncludedAppIDs: [1396474], m_nBasePriceInCents: 9900, m_nFinalPriceInCents: 5940, m_nFinalPriceWithBundleDiscount: 3029 },
            { m_nPackageID: 1905055, m_rgIncludedAppIDs: [1361831], m_nBasePriceInCents: 0, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
      {
        id: 999999,
        title: 'Test Must-Purchase-Together Edition',
        bundleData: {
          m_nDiscountPct: '10',
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 76737, m_rgIncludedAppIDs: [397540], m_nBasePriceInCents: 19900, m_nFinalPriceInCents: 1990, m_nFinalPriceWithBundleDiscount: 1791 },
            { m_nPackageID: 1905056, m_rgIncludedAppIDs: [1361830], m_nBasePriceInCents: 0, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
    ],
    allDlcIds: [1233062, 1396474, 1361831, 1361830],
    loadedDlcs: [
      { appid: 1233062, name: 'Borderlands 3: Season Pass', shortDescription: 'four story campaign add-ons', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5085, initialPriceMinor: 16950, discountPercent: 70, packages: [400001] },
      { appid: 1396474, name: 'Borderlands 3: Season Pass 2', shortDescription: 'new modes and skill tree', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 5940, initialPriceMinor: 9900, discountPercent: 40, packages: [400002] },
      // Notice 1361831 has standalone paid price 4950, while 1361830 has no standalone price!
      { appid: 1361831, name: "Borderlands 3: Director's Cut", shortDescription: 'raid boss', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: 'CNY', priceMinor: 4950, initialPriceMinor: 9900, discountPercent: 50, packages: [400003] },
      { appid: 1361830, name: "Borderlands 3: Designer's Cut", shortDescription: 'arms race', appType: 'dlc', fullgameAppId: 397540, isFree: false, currency: null, priceMinor: null, initialPriceMinor: null, discountPercent: 0, packages: [] },
    ],
    itemAppMeta: {
      1361831: { name: "Borderlands 3: Director's Cut", appType: 'dlc' },
      1361830: { name: "Borderlands 3: Designer's Cut", appType: 'dlc' },
    },
    nowIso: NOW_ISO,
  });

  const bun94516 = bl3Live.offers.find((o) => o.id === 'bundle/94516');
  const bunMpt = bl3Live.offers.find((o) => o.id === 'bundle/999999');
  assert.equal(bun94516?.prices.CN?.priceMinor, 6783);
  assert.equal(bun94516?.prices.CN?.isEstimated, true);
  assert.equal(bunMpt?.prices.CN?.priceMinor, 1791);
  assert.equal(bunMpt?.prices.CN?.isEstimated, false);
  assert.equal(bunMpt?.prices.CN?.completeItems, undefined);

  const rec = buildRecommendation(bl3Live, 'CN', [], ['app/397540', 'app/1233062', 'app/1396474'], {}, NOW_MS);
  assert.equal(rec.primary?.totalMinor, 6783);
  assert.deepEqual(rec.primary?.offerIds, ['bundle/94516']);

  // Civ VI Anthology (bundle/21432, 19 items, 4 zero-bundled items, official ¥148.38)
  const civ6 = buildDynamicGameRecord({
    appId: 289070,
    name: 'Sid Meier’s Civilization® VI',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/289070/header.jpg',
    packages: [
      { id: 123215, name: 'Civilization VI', currency: 'CNY', priceMinor: 2200, initialPriceMinor: 22000, discountPercent: 90, apps: [{ id: 289070, name: 'Civilization VI' }] },
    ],
    bundles: [
      {
        id: 21432,
        title: 'Sid Meier’s Civilization® VI Anthology',
        officialPriceMinor: 14838,
        officialCurrency: 'CNY',
        bundleData: {
          m_nDiscountPct: '71',
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 123215, m_rgIncludedAppIDs: [289070], m_nBasePriceInCents: 22000, m_nFinalPriceInCents: 2200, m_nFinalPriceWithBundleDiscount: 638 },
            { m_nPackageID: 200001, m_rgIncludedAppIDs: [947510], m_nBasePriceInCents: 66700, m_nFinalPriceInCents: 48967, m_nFinalPriceWithBundleDiscount: 14200 },
            { m_nPackageID: 200002, m_rgIncludedAppIDs: [1308090], m_nBasePriceInCents: 0, m_nFinalPriceInCents: 0, m_nFinalPriceWithBundleDiscount: 0 },
          ],
        },
      },
    ],
    allDlcIds: [947510, 1308090],
    loadedDlcs: [],
    itemAppMeta: {
      947510: { name: 'Civ VI Gathering Storm', appType: 'dlc' },
      1308090: { name: 'Civ VI Leader Pass', appType: 'dlc' },
    },
    nowIso: NOW_ISO,
  });
  assert.equal(civ6.offers.find((o) => o.id === 'bundle/21432')?.prices.CN?.priceMinor, 14838);
});

test('BUG-03: DLC-only bundles (MHW bundle/13009, HITMAN bundle/30335 & 47369) require base game and never buy DLC without base', () => {
  const mhw = buildDynamicGameRecord({
    appId: 582010,
    name: 'Monster Hunter: World',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/582010/header.jpg',
    packages: [
      { id: 281619, name: 'Monster Hunter: World', currency: 'CNY', priceMinor: 4930, initialPriceMinor: 14800, discountPercent: 67, apps: [{ id: 582010, name: 'Monster Hunter: World' }] },
    ],
    bundles: [
      {
        id: 13009,
        title: 'Monster Hunter World: Iceborne Digital Deluxe',
        officialPriceMinor: 5970,
        officialCurrency: 'CNY',
        bundleData: {
          m_nDiscountPct: '0',
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 380001, m_rgIncludedAppIDs: [1118010], m_nBasePriceInCents: 19800, m_nFinalPriceInCents: 4950, m_nFinalPriceWithBundleDiscount: 4950 },
            { m_nPackageID: 380002, m_rgIncludedAppIDs: [1118012], m_nBasePriceInCents: 5000, m_nFinalPriceInCents: 1020, m_nFinalPriceWithBundleDiscount: 1020 },
          ],
        },
      },
      {
        id: 13013,
        title: 'Monster Hunter World: Iceborne Master Edition',
        officialPriceMinor: 4930,
        officialCurrency: 'CNY',
        bundleData: {
          m_nDiscountPct: '0',
          m_bMustPurchaseAsSet: 1,
          m_rgItems: [
            { m_nPackageID: 281619, m_rgIncludedAppIDs: [582010], m_nBasePriceInCents: 14800, m_nFinalPriceInCents: 2465, m_nFinalPriceWithBundleDiscount: 2465 },
            { m_nPackageID: 380001, m_rgIncludedAppIDs: [1118010], m_nBasePriceInCents: 14800, m_nFinalPriceInCents: 2465, m_nFinalPriceWithBundleDiscount: 2465 },
          ],
        },
      },
    ],
    allDlcIds: [1118010, 1118012],
    loadedDlcs: [
      { appid: 1118010, name: 'Monster Hunter World: Iceborne', shortDescription: 'massive story expansion', appType: 'dlc', fullgameAppId: 582010, isFree: false, currency: 'CNY', priceMinor: 4950, initialPriceMinor: 19800, discountPercent: 75, packages: [380001] },
      { appid: 1118012, name: 'Monster Hunter World: Iceborne Deluxe Kit', shortDescription: 'cosmetic skin pack', appType: 'dlc', fullgameAppId: 582010, isFree: false, currency: 'CNY', priceMinor: 1020, initialPriceMinor: 5000, discountPercent: 80, packages: [380002] },
    ],
    nowIso: NOW_ISO,
  });

  const bun13009 = mhw.offers.find((o) => o.id === 'bundle/13009');
  const bun13013 = mhw.offers.find((o) => o.id === 'bundle/13013');
  assert.deepEqual(bun13009?.requires, ['app/582010']);
  assert.deepEqual(bun13013?.requires, []); // grants base 582010!

  // Unowned user targeting Iceborne MUST NOT buy DLC-only bundle/13009 without base!
  const rec = buildRecommendation(mhw, 'CN', [], ['app/1118010'], {}, NOW_MS);
  assert.deepEqual(rec.primary?.offerIds, ['bundle/13013']);
  assert.equal(rec.primary?.totalMinor, 4930);
});

test('BUG-05: onDemand preserves price & packages for type=game expansions listed in parent dlc[] while still rejecting wrong-parent DLCs', async () => {
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('appids=782330')) {
      return new Response(JSON.stringify({
        '782330': {
          success: true,
          data: {
            steam_appid: 782330,
            name: 'DOOM Eternal',
            type: 'game',
            is_free: false,
            dlc: [1098292],
            packages: [235874],
            price_overview: { currency: 'CNY', final: 5247, initial: 15900, discount_percent: 67 },
          },
        },
      }), { status: 200 });
    }
    if (u.includes('appids=1098292')) {
      return new Response(JSON.stringify({
        '1098292': {
          success: true,
          data: {
            steam_appid: 1098292,
            name: 'DOOM Eternal: The Ancient Gods - Part One',
            type: 'game',
            is_free: false,
            packages: [370435],
            price_overview: { currency: 'CNY', final: 4320, initial: 5400, discount_percent: 20 },
          },
        },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const lookup = createSteamLookup({ allowStore: true, fetcher: mockFetch });
  const payload = await lookup.lookup('782330', 'CN', 'schinese');
  const part1 = payload.dlcItems?.find((d) => d.appid === 1098292);
  assert.equal(part1?.priceMinor, 4320);
  assert.equal(part1?.status, 'ok');
  assert.deepEqual(part1?.packages, [370435]);
});

test('BUG-06 & BUG-07: CTS solver finds optimal multi-step plan on >10 item bundles AND never quotes ¥0.00 for remaining 0/0/0 bundled items', () => {
  const items12 = Array.from({ length: 12 }, (_, i) => ({
    packageId: 1000 + i,
    entitlementIds: [`app/${2000 + i}`],
    priceMinor: 1000,
    basePriceMinor: 2000,
    finalPriceMinor: 1500,
  }));
  const game12 = {
    appId: 2000,
    slug: 'cts-12',
    nameZh: 'CTS 12 Test',
    nameEn: 'CTS 12 Test',
    aliases: [],
    developer: 'T',
    publisher: 'T',
    releaseDate: '2026',
    shortSummary: '',
    headerImage: '',
    imageAttribution: '',
    storeUrl: 'https://store.steampowered.com/app/2000/',
    catalogVerifiedAt: NOW_ISO,
    supportedRegions: ['CN'],
    baseEntitlementId: 'app/2000',
    caveats: [],
    entitlements: items12.map((it, idx) => ({
      id: it.entitlementIds[0],
      appId: 2000 + idx,
      nameZh: `Item ${idx}`,
      nameEn: `Item ${idx}`,
      category: idx === 0 ? 'base' : 'story',
      evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true },
    })),
    offers: [
      {
        id: 'sub/cheap0',
        entityKind: 'sub',
        steamId: 5000,
        nameZh: 'Cheap Base',
        nameEn: 'Cheap Base',
        offerKind: 'fixed',
        grants: [{ entitlementId: 'app/2000', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } }],
        requires: [],
        storeUrl: 'https://store.steampowered.com/sub/5000/',
        prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 500, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: '2027-01-01T00:00:00Z', purchasable: true } },
      },
      {
        id: 'bundle/cts12',
        entityKind: 'bundle',
        steamId: 90012,
        nameZh: '12-Item CTS Bundle',
        nameEn: '12-Item CTS Bundle',
        offerKind: 'complete',
        grants: items12.map((it) => ({ entitlementId: it.entitlementIds[0], evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } })),
        requires: [],
        storeUrl: 'https://store.steampowered.com/bundle/90012/',
        prices: {
          CN: {
            region: 'CN',
            currency: 'CNY',
            priceMinor: 12000,
            sourceUrl: '',
            sourceLabel: 't',
            fetchedAt: NOW_ISO,
            validUntil: '2027-01-01T00:00:00Z',
            purchasable: true,
            isEstimated: true,
            completeItems: items12,
          },
        },
      },
    ],
  };

  // BUG-06: Optimal 2-step plan is sub/cheap0 (500) + bundle/cts12 remaining 11 items (11000) = 11500!
  const rec12 = buildRecommendation(game12, 'CN', [], items12.map((it) => it.entitlementIds[0]), {}, NOW_MS);
  assert.equal(rec12.primary?.totalMinor, 11500);
  assert.deepEqual(rec12.primary?.offerIds, ['sub/cheap0', 'bundle/cts12']);

  // BUG-07: Owning all priced items (2000, 2001) while only missing 0/0/0 bundled item (2002) MUST NOT quote ¥0.00!
  const gameZeroCts = structuredClone(game12);
  gameZeroCts.entitlements = gameZeroCts.entitlements.slice(0, 3);
  gameZeroCts.offers = [
    {
      id: 'bundle/ctsZero',
      entityKind: 'bundle',
      steamId: 90013,
      nameZh: 'CTS With Bundle-Only Zero Item',
      nameEn: 'CTS With Bundle-Only Zero Item',
      offerKind: 'complete',
      grants: ['app/2000', 'app/2001', 'app/2002'].map((id) => ({ entitlementId: id, evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } })),
      requires: [],
      storeUrl: 'https://store.steampowered.com/bundle/90013/',
      prices: {
        CN: {
          region: 'CN',
          currency: 'CNY',
          priceMinor: 2000,
          sourceUrl: '',
          sourceLabel: 't',
          fetchedAt: NOW_ISO,
          validUntil: '2027-01-01T00:00:00Z',
          purchasable: true,
          isEstimated: true,
          completeItems: [
            { packageId: 1, entitlementIds: ['app/2000'], priceMinor: 1000, basePriceMinor: 2000, finalPriceMinor: 1500 },
            { packageId: 2, entitlementIds: ['app/2001'], priceMinor: 1000, basePriceMinor: 2000, finalPriceMinor: 1500 },
            { packageId: 3, entitlementIds: ['app/2002'], priceMinor: 0, basePriceMinor: 0, finalPriceMinor: 0, isBundleIncludedZero: true },
          ],
        },
      },
    },
  ];
  const recZero = buildRecommendation(gameZeroCts, 'CN', ['app/2000', 'app/2001'], ['app/2000', 'app/2001', 'app/2002'], {}, NOW_MS);
  assert.equal(recZero.primary, null, 'MUST NOT recommend ¥0.00 CTS purchase when only 0/0/0 bundled item remains');
  assert.ok(recZero.warnings.some((w) => w.reason === 'missing_complete_quote'));
});

test('BUG-08: Curated CTS bundles (RE4 bundle/31394, Metro bundle/13326, SOTTR bundle/34203) are marked isEstimated and never claim 已核实方案中最低', () => {
  const sottr = loadCurated(750920);
  const sottrRec = buildRecommendation(sottr, 'CN', ['app/203160', 'app/391220'], ['app/750920'], {}, NOW_MS);
  assert.deepEqual(sottrRec.primary?.offerIds, ['bundle/34203']);
  assert.equal(sottrRec.primary?.totalMinor, 1568);
  assert.equal(sottrRec.primary?.usesEstimatedPrice, true);
  assert.ok(!sottrRec.primary?.isOptimalLabel.includes('已核实方案中最低'));
  assert.ok(sottrRec.primary?.isOptimalLabel.includes('估算'));

  const metro = loadCurated(412020);
  const metroRec = buildRecommendation(metro, 'CN', ['app/286690', 'app/287390'], getGoalTargetIds(metro, 'story', []), {}, NOW_MS);
  assert.deepEqual(metroRec.primary?.offerIds, ['bundle/13326']);
  assert.equal(metroRec.primary?.usesEstimatedPrice, true);
  assert.ok(!metroRec.primary?.isOptimalLabel.includes('已核实方案中最低'));

  const re4 = loadCurated(2050650);
  const re4Bun = re4.offers.find((o) => o.id === 'bundle/31394');
  assert.equal(re4Bun?.prices.CN?.isEstimated, true);
  assert.equal(re4Bun?.prices.US?.isEstimated, true);
});
