// Independent regression tests for Audit P1 bugs BUG-09 through BUG-15.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDynamicGameRecord, classifyDlcCategory, classifyEditionTier, mergeDlcBatchIntoGame } from '../dist-qa/lib/steamParser.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { parseBatchOwnedInput, parseSteamProfileInput, summarizeDlcConfirmation, mergeImportedLibrary } from '../dist-qa/lib/steamInventory.js';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';
import { parseShareParams } from '../dist-qa/lib/share.js';
import { parseUserPriceToMinor } from '../dist-qa/lib/format.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const NOW_ISO = '2026-12-27T03:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO) + 1000;

function readSrc(rel) {
  return fs.readFileSync(path.join(rootDir, rel), 'utf8');
}

test('BUG-09: unknown imported DLCs degrade solver verdict (never silently assume unowned) & DynamicGamePage receives importedLibrary', () => {
  const re4 = JSON.parse(readSrc('src/data/games/2050650.json'));
  const lib = mergeImportedLibrary(null, [{ appId: 2050650, name: 'Resident Evil 4' }], { source: 'batch', nowIso: NOW_ISO });
  const summary = summarizeDlcConfirmation(re4, lib, ['app/2050650']);
  assert.ok(summary.unknownIds.includes('app/2109300'));

  const rec = buildRecommendation(
    re4,
    'CN',
    ['app/2050650'],
    getGoalTargetIds(re4, 'story', []),
    {},
    NOW_MS,
    { unknownOwnedIds: summary.unknownIds },
  );
  assert.deepEqual(rec.unconfirmedTargetIds, ['app/2109300']);
  assert.equal(rec.hasIncompleteCoverage, true);
  assert.ok(!rec.primary?.isOptimalLabel.includes('已核实方案中最低'), `Must not claim verified lowest with unknown DLC: ${rec.primary?.isOptimalLabel}`);
  assert.ok(rec.primary?.isOptimalLabel.includes('未确认 DLC'));

  // Verify App.tsx wires importedLibrary & onSetDlcStatus to DynamicGamePage and does NOT bake stale ownedIds on save
  const appSrc = readSrc('src/App.tsx');
  assert.ok(appSrc.includes('resolveSelectionWithImportedLibrary(currentAppId)'));
  assert.ok(appSrc.includes('importedLibrary={userState.importedLibrary}'));
  assert.ok(appSrc.includes('onSetDlcStatus={handleSetDlcStatus}'));
  const dynSrc = readSrc('src/pages/DynamicGamePage.tsx');
  assert.ok(dynSrc.includes('importedLibrary={importedLibrary}'));
  assert.ok(dynSrc.includes('onSetDlcStatus={onSetDlcStatus}'));
});

test('BUG-10: steamInventory allows "The Password Game" in GetOwnedGames JSON & accepts www.steamcommunity.com while still blocking real secrets', () => {
  const wwwRes = parseSteamProfileInput('https://www.steamcommunity.com/profiles/76561198000000001');
  assert.equal(wwwRes.kind, 'steamid64');
  assert.equal(wwwRes.steamId64, '76561198000000001');

  const wwwVanity = parseSteamProfileInput('www.steamcommunity.com/id/gabelogannewell');
  assert.equal(wwwVanity.kind, 'vanity');
  assert.equal(wwwVanity.vanity, 'gabelogannewell');

  const batch = parseBatchOwnedInput(
    JSON.stringify({
      response: {
        games: [
          { appid: 2050650, name: 'Resident Evil 4' },
          { appid: 2512030, name: 'The Password Game' },
        ],
      },
    }),
  );
  assert.equal(batch.error, undefined);
  assert.deepEqual(batch.games.map((g) => g.appId), [2050650, 2512030]);

  // Real credential patterns MUST still be rejected!
  for (const secret of [
    'password=super' + 'secret 2050650',
    'steamLoginSecure=7656' + '1198000000001%7C%7Cabc',
    'Cookie: sessionid' + '=0123456789abcdef',
    'api_key: ABC' + 'DEF1234567890',
    'eyJhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxMjM0NTYifQ.sig',
  ]) {
    assert.ok(parseBatchOwnedInput(secret).error, `must block secret: ${secret}`);
  }
});

test('BUG-11: single-game + expansion/character packages stay deluxe (not collection) and cosmetic Deluxe Upgrades do not enter playable goal', () => {
  assert.equal(classifyEditionTier('MONSTER HUNTER RISE + SUNBREAK 组合包', 'MONSTER HUNTER RISE', true), 'deluxe');
  assert.equal(classifyEditionTier('MONSTER HUNTER RISE + SUNBREAK 双重豪华组合包', 'MONSTER HUNTER RISE', true), 'deluxe');
  assert.equal(classifyEditionTier('Devil May Cry 5 + Vergil', 'Devil May Cry 5', true), 'deluxe');
  assert.equal(classifyEditionTier('Street Fighter V: Champion Edition + Season 5 Premium Pass Bundle', 'Street Fighter V', true), 'deluxe');
  assert.equal(classifyEditionTier('Game Alpha + Game Beta Twin Pack', 'Game Alpha', true), 'collection');

  // Cosmetic / unverified Deluxe Upgrade MUST NOT become season_pass!
  assert.equal(classifyDlcCategory('Resident Evil 4 Deluxe Upgrade', 'Contains costumes, weapons, and filters'), 'cosmetic');
  assert.equal(classifyDlcCategory('《龙腾世纪™：影障守护者》豪华版升级', ''), 'unknown');
  assert.notEqual(classifyDlcCategory('《龙腾世纪™：影障守护者》豪华版升级', ''), 'season_pass');

  // Verify stress-test-200.mjs actually fetches real bundles instead of hardcoding bundles: []
  const stressSrc = readSrc('scripts/stress-test-200.mjs');
  assert.ok(stressSrc.includes('fetchStoreBundleSnapshot'));
  assert.ok(!stressSrc.includes('bundles: [],\n    allDlcIds,\n    loadedDlcs,'));
});

test('BUG-12: solveShoppingCart merges valid prices across games, fixes cross-game saving flag, isolates separate baseline, and UI includes custom goal', () => {
  const makeG = (appId, name, extraEnts, offers) => ({
    appId, slug: `app-${appId}`, nameZh: name, nameEn: name, aliases: [], developer: 'T', publisher: 'T',
    releaseDate: '2026', shortSummary: '', headerImage: '', imageAttribution: '',
    storeUrl: `https://store.steampowered.com/app/${appId}/`, catalogVerifiedAt: NOW_ISO,
    supportedRegions: ['CN'], baseEntitlementId: `app/${appId}`, caveats: [],
    entitlements: [
      { id: `app/${appId}`, appId, nameZh: name, nameEn: name, category: 'base', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
      ...extraEnts,
    ],
    offers,
  });
  const sharedNoPrice = {
    id: 'bundle/777', entityKind: 'bundle', steamId: 777, nameZh: 'Shared Pack', nameEn: 'Shared Pack', offerKind: 'fixed',
    grants: [
      { entitlementId: 'app/10', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
      { entitlementId: 'app/20', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
    ],
    requires: [], storeUrl: 'https://store.steampowered.com/bundle/777/',
    prices: {},
  };
  const sharedWithPrice = {
    ...sharedNoPrice,
    prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 5000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: '2027-01-01T00:00:00Z', purchasable: true } },
  };
  const g10 = makeG(10, 'G10', [], [
    { id: 'sub/10', entityKind: 'sub', steamId: 10, nameZh: 'G10 Base', nameEn: 'G10', offerKind: 'fixed', grants: [{ entitlementId: 'app/10', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } }], requires: [], storeUrl: 'https://store.steampowered.com/sub/10/', prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 8000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: '2027-01-01T00:00:00Z', purchasable: true } } },
    sharedNoPrice,
  ]);
  const g20 = makeG(20, 'G20', [{ id: 'app/201', appId: 201, nameZh: 'G20 Cosmetic', nameEn: 'G20 Cosmetic', category: 'cosmetic', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } }], [
    { id: 'sub/20', entityKind: 'sub', steamId: 20, nameZh: 'G20 Base', nameEn: 'G20', offerKind: 'fixed', grants: [{ entitlementId: 'app/20', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } }], requires: [], storeUrl: 'https://store.steampowered.com/sub/20/', prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 8000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: '2027-01-01T00:00:00Z', purchasable: true } } },
    sharedWithPrice,
  ]);
  const cartRep = solveShoppingCart(
    [
      { game: g10, directOwnedIds: [], targetIds: ['app/10'] },
      { game: g20, directOwnedIds: [], targetIds: ['app/20'] },
    ],
    'CN',
    'budget',
    {},
    NOW_MS,
  );
  assert.equal(cartRep.combinedTotalMinor, 5000);
  assert.deepEqual(cartRep.lines.map((l) => l.offerId), ['bundle/777']);
  assert.equal(cartRep.separateTotalMinor, 13000); // g10 solo = 8000, g20 solo = 5000 (has bundle/777) -> isolated baseline!

  // Non-target unowned cosmetic in another already-satisfied game MUST NOT trigger false isCrossGameSaving!
  const g10b = makeG(10, 'G10', [], [
    {
      id: 'sub/10plus201', entityKind: 'sub', steamId: 109, nameZh: 'G10 + stray G20 cosmetic', nameEn: 'G10 + cosmetic', offerKind: 'fixed',
      grants: [
        { entitlementId: 'app/10', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
        { entitlementId: 'app/201', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
      ],
      requires: [], storeUrl: 'https://store.steampowered.com/sub/109/',
      prices: { CN: { region: 'CN', currency: 'CNY', priceMinor: 4000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: '2027-01-01T00:00:00Z', purchasable: true } },
    },
  ]);
  const cartFalseCross = solveShoppingCart(
    [
      { game: g10b, directOwnedIds: [], targetIds: ['app/10'] },
      { game: g20, directOwnedIds: ['app/20'], targetIds: ['app/20'] },
    ],
    'CN',
    'budget',
    {},
    NOW_MS,
  );
  assert.equal(cartFalseCross.lines[0]?.isCrossGameSaving, false);
  assert.deepEqual(cartFalseCross.lines[0]?.coveredGameAppIds, [10]);

  // Verify ShoppingListPanel is mounted in FavoritesPage & includes <option value="custom">
  assert.ok(readSrc('src/pages/FavoritesPage.tsx').includes('<ShoppingListPanel'));
  assert.ok(readSrc('src/components/ShoppingListPanel.tsx').includes('value="custom"'));
});

test('BUG-13: multi-region (JP/HK/TW/GB/EU) preserves native JPY/HKD/TWD/GBP/EUR currencies without CNY contamination across parser, share, format, NavBar, storage, worker', () => {
  const jpGame = buildDynamicGameRecord({
    appId: 2050650,
    name: 'Resident Evil 4',
    region: 'JP',
    headerImage: '',
    packages: [
      { id: 794618, name: 'Resident Evil 4', currency: 'JPY', priceMinor: 99700, initialPriceMinor: 399000, discountPercent: 75, apps: [{ id: 2050650, name: 'Resident Evil 4' }] },
    ],
    bundles: [
      {
        id: 31394,
        title: 'Extra DLC Pack',
        officialPriceMinor: 17500,
        officialCurrency: 'JPY',
        bundleData: {
          m_nDiscountPct: '22',
          m_bMustPurchaseAsSet: 0,
          m_rgItems: [
            { m_nPackageID: 754273, m_rgIncludedAppIDs: [2109301], m_nBasePriceInCents: 30000, m_nFinalPriceInCents: 22500, m_nFinalPriceWithBundleDiscount: 17500 },
          ],
        },
      },
    ],
    allDlcIds: [2109301],
    loadedDlcs: [],
    nowIso: NOW_ISO,
  });

  const subJp = jpGame.offers.find((o) => o.id === 'sub/794618')?.prices.JP;
  const bunJp = jpGame.offers.find((o) => o.id === 'bundle/31394')?.prices.JP;
  assert.equal(subJp?.currency, 'JPY');
  assert.equal(subJp?.priceMinor, 99700);
  assert.equal(bunJp?.currency, 'JPY');
  assert.equal(bunJp?.priceMinor, 17500);

  // Batch DLC merge also preserves EU -> EUR currency and cc=de
  const euGame = buildDynamicGameRecord({
    appId: 2050650,
    name: 'Resident Evil 4',
    region: 'EU',
    headerImage: '',
    packages: [],
    bundles: [],
    allDlcIds: [2109300],
    loadedDlcs: [],
    nowIso: NOW_ISO,
  });
  const euMerged = mergeDlcBatchIntoGame(
    euGame,
    [{ appid: 2109300, name: 'Separate Ways', appType: 'dlc', fullgameAppId: 2050650, isFree: false, currency: 'EUR', priceMinor: 999, initialPriceMinor: 999, discountPercent: 0, packages: [931349] }],
    'EU',
    NOW_ISO,
  );
  assert.equal(euMerged.offers.find((o) => o.id === 'sub/931349')?.prices.EU?.currency, 'EUR');
  assert.equal(euMerged.offers.find((o) => o.id === 'sub/931349')?.prices.EU?.priceMinor, 999);
  assert.ok(euMerged.offers.find((o) => o.id === 'sub/931349')?.prices.EU?.sourceUrl.includes('cc=de'));

  // share.ts accepts all 7 regions
  for (const r of ['CN', 'US', 'JP', 'HK', 'TW', 'GB', 'EU']) {
    assert.equal(parseShareParams(`?region=${r}&goal=story`).region, r);
  }
  // format.ts parses HK$, NT$, £, €
  assert.equal(parseUserPriceToMinor('HK$ 74.50'), 7450);
  assert.equal(parseUserPriceToMinor('NT$ 297'), 29700);
  assert.equal(parseUserPriceToMinor('£ 8.74'), 874);
  assert.equal(parseUserPriceToMinor('€ 9.99'), 999);

  // Worker fetchPackageInfo uses MULTI_REGION_META[region].cc (NOT region.toLowerCase() -> cc=eu!)
  const workerSrc = readSrc('worker/index.ts');
  assert.ok(!workerSrc.includes('const cc = region.toLowerCase();'));
  assert.ok(readSrc('src/components/NavBar.tsx').includes('MULTI_REGION_LIST'));
  assert.ok(readSrc('src/lib/storage.ts').includes('isSupportedRegion'));
});

test('BUG-14 & BUG-15: worker caches singleton SteamLookup, protects /api/inventory & /api/games/:id/dlcs, prunes expired cache, and reads price_history_stats', () => {
  const workerSrc = readSrc('worker/index.ts');
  assert.ok(workerSrc.includes('STEAM_LOOKUP_SINGLETONS'), 'must cache module-level createSteamLookup singletons');
  assert.ok(workerSrc.includes('checkInventoryRateLimit'), 'must rate-limit /api/inventory');
  assert.ok(workerSrc.includes('INVENTORY_PENDING'), 'must coalesce concurrent /api/inventory calls');
  assert.ok(workerSrc.includes('ids_not_in_parent_dlc_list'), 'must validate DLC batch IDs against parent game');
  assert.ok(workerSrc.includes('DELETE FROM game_cache WHERE expires_at < ?'), 'scheduled() must prune expired game_cache rows');
  assert.ok(workerSrc.includes('FROM price_history_stats'), 'handleApiHistory must read authoritative price_history_stats');
  assert.ok(workerSrc.includes('recordPriceSnapshotToD1'), 'dynamic game detail and cron must share snapshot recorder');
});
