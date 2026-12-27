import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { solveDetailed } from '../dist-qa/solver/solve.js';
import { buildCompleteQuotes, buildRecommendation, REGION_CONFIG } from '../dist-qa/solver/recommend.js';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';
import { MULTI_REGION_META } from '../dist-qa/lib/regions.js';
import {
  buildDynamicGameRecord,
  extractBundleFreeItemAppIds,
  getEditionTierLabel,
} from '../dist-qa/lib/steamParser.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('NEW-01: non-CN region restriction & compliance notice rendered outside custom goal block', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/pages/GamePage.tsx'), 'utf8');
  const customBlockIdx = src.indexOf("{selection.goal === 'custom' && (");
  assert.ok(customBlockIdx > 0, 'custom goal block must exist');
  const afterCustomClose = src.slice(customBlockIdx);
  const detailsCloseIdx = afterCustomClose.indexOf('</details>');
  assert.ok(detailsCloseIdx > 0, 'custom goal details must close');
  const outside = afterCustomClose.slice(detailsCloseIdx);
  assert.ok(
    outside.includes('REGION_COMPLIANCE_NOTICE'),
    'REGION_COMPLIANCE_NOTICE must be rendered OUTSIDE custom goal block',
  );
  assert.ok(
    outside.includes("region !== 'CN'"),
    'region !== CN notice must guard compliance message outside custom goal block',
  );
});

test('Directive #8: EU region explicitly discloses Germany (cc=de) data source', () => {
  assert.equal(MULTI_REGION_META.EU.cc, 'de');
  assert.match(MULTI_REGION_META.EU.label, /德国区参考/);
  assert.match(MULTI_REGION_META.EU.restrictionNote, /德国区.*cc=de/);
  assert.match(REGION_CONFIG.EU.label, /德国区参考/);
  assert.match(MULTI_REGION_META.EU.shortLabel, /de/i);
});

test('NEW-02: 0/0/0 bundle item rejected when officialPriceMinor is missing/mismatched and DLC metadata missing', () => {
  const game = buildDynamicGameRecord({
    appId: 900001,
    name: 'Test Game',
    region: 'CN',
    packages: [
      {
        id: 5001,
        name: 'Test Game',
        currency: 'CNY',
        priceMinor: 10000,
        initialPriceMinor: 10000,
        discountPercent: 0,
        apps: [{ id: 900001, name: 'Test Game' }],
      },
    ],
    allDlcIds: [900002],
    loadedDlcs: [], // Missing DLC metadata!
    bundles: [
      {
        id: 88001,
        title: 'Test Game Complete',
        officialPriceMinor: null, // NO official HTML total match!
        officialCurrency: 'CNY',
        bundleData: {
          m_bMustPurchaseAsSet: 0,
          m_nDiscountPct: 10,
          m_rgItems: [
            {
              m_nPackageID: 5001,
              m_rgIncludedAppIDs: [900001],
              m_nBasePriceInCents: 10000,
              m_nFinalPriceInCents: 10000,
              m_nFinalPriceWithBundleDiscount: 9000,
            },
            {
              m_nPackageID: 5002,
              m_rgIncludedAppIDs: [900002],
              m_nBasePriceInCents: 0,
              m_nFinalPriceInCents: 0,
              m_nFinalPriceWithBundleDiscount: 0,
            },
          ],
        },
      },
    ],
    nowIso: '2026-12-27T00:00:00.000Z',
  });
  const bun = game.offers.find((o) => o.id === 'bundle/88001');
  assert.ok(bun, 'bundle should be parsed');
  assert.equal(bun.prices.CN.priceMinor, null, 'unverified 0/0/0 without official match must invalidate bundle price');
});

test('NEW-02: 0/0/0 bundle item still accepted when official HTML price explicitly matches sum', () => {
  const game = buildDynamicGameRecord({
    appId: 900010,
    name: 'Verified Game',
    region: 'CN',
    packages: [
      {
        id: 5011,
        name: 'Verified Game',
        currency: 'CNY',
        priceMinor: 10000,
        initialPriceMinor: 10000,
        discountPercent: 0,
        apps: [{ id: 900010, name: 'Verified Game' }],
      },
    ],
    allDlcIds: [900011],
    loadedDlcs: [],
    bundles: [
      {
        id: 88010,
        title: 'Verified Game Ultimate Edition',
        officialPriceMinor: 9000,
        officialCurrency: 'CNY',
        bundleData: {
          m_bMustPurchaseAsSet: 0,
          m_nDiscountPct: 10,
          m_rgItems: [
            {
              m_nPackageID: 5011,
              m_rgIncludedAppIDs: [900010],
              m_nBasePriceInCents: 10000,
              m_nFinalPriceInCents: 10000,
              m_nFinalPriceWithBundleDiscount: 9000,
            },
            {
              m_nPackageID: 5012,
              m_rgIncludedAppIDs: [900011],
              m_nBasePriceInCents: 0,
              m_nFinalPriceInCents: 0,
              m_nFinalPriceWithBundleDiscount: 0,
            },
          ],
        },
      },
    ],
    nowIso: '2026-12-27T00:00:00.000Z',
  });
  const bun = game.offers.find((o) => o.id === 'bundle/88010');
  assert.equal(bun.prices.CN.priceMinor, 9000);
  assert.equal(bun.prices.CN.completeItems[1].isBundleIncludedZero, true);
});

test('NEW-03: onDemand.ts sets parentVerified strictly for dlc+matching parent, not standalone game', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/lib/onDemand.ts'), 'utf8');
  assert.ok(
    src.includes("const parentVerified = dlcType === 'dlc' && dlcParentAppId === appid;"),
    'parentVerified must require dlcType === dlc and matching parentAppId',
  );
  assert.ok(
    !/const\s+parentVerified\s*=.*isStandaloneExpansion/.test(src),
    'parentVerified must NOT OR with isStandaloneExpansion',
  );
  assert.ok(
    src.includes('const allowPriceAndPackages = parentVerified || isStandaloneExpansion;'),
    'standalone expansions should still preserve price/packages for steamParser HTML verification',
  );
});

test('NEW-04 (P1) & Directive #3: 15-item CTS + 13 cheaper standalones exact 8500; maxNodes cap bans "最低"', () => {
  // 15 items: each standalone is cheaper for the first 13 (500 vs 1000 in bundle),
  // last 2 items are 1000 each in bundle (no standalone).
  // Exact optimal: buy 13 standalones (13 * 500 = 6500) + bundle for remaining 2 (2000) = 8500!
  const items = Array.from({ length: 15 }, (_, i) => `app/${1000 + i}`);
  const offers = [
    {
      id: 'bundle/cts15',
      items,
      kind: 'complete',
      price: null,
      completeItems: items.map((id) => ({ items: [id], price: 1000 })),
      region: 'CN',
      currency: 'CNY',
    },
    ...items.slice(0, 13).map((id, i) => ({
      id: `sub/s${i}`,
      items: [id],
      kind: 'fixed',
      price: 500,
      region: 'CN',
      currency: 'CNY',
    })),
  ];

  const exactRes = solveDetailed({
    owned: [],
    target: items,
    region: 'CN',
    currency: 'CNY',
    offers,
    maxNodes: 200000,
  });
  assert.ok(exactRes, 'must find exact plan');
  assert.equal(exactRes.cost, 8500, 'must find exact optimal 8500 instead of 15000 or 2-removal truncation');
  assert.equal(exactRes.exhaustive, true);

  // Also test through recommend.ts full pipeline
  const nowIso = '2026-12-27T00:00:00.000Z';
  const validUntil = '2026-12-28T00:00:00.000Z';
  const game = {
    appId: 1000,
    slug: 'cts15-test',
    nameZh: 'CTS15 测试游戏',
    nameEn: 'CTS15 Test',
    aliases: [],
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2026',
    shortSummary: 'Test',
    headerImage: '',
    imageAttribution: 'Test',
    storeUrl: 'https://store.steampowered.com/app/1000/',
    catalogVerifiedAt: nowIso,
    supportedRegions: ['CN'],
    baseEntitlementId: 'app/1000',
    caveats: [],
    dataTrust: 'verified',
    entitlements: items.map((id, i) => ({
      id,
      appId: 1000 + i,
      nameZh: `Item ${i}`,
      nameEn: `Item ${i}`,
      category: i === 0 ? 'base' : 'story',
      evidence: { sourceUrl: 'https://store.steampowered.com/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true },
    })),
    offers: [
      {
        id: 'bundle/cts15',
        entityKind: 'bundle',
        steamId: 99915,
        nameZh: 'CTS 15 捆绑包',
        nameEn: 'CTS 15 Bundle',
        offerKind: 'complete',
        grants: items.map((id) => ({
          entitlementId: id,
          evidence: { sourceUrl: 'https://store.steampowered.com/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true },
        })),
        requires: [],
        storeUrl: 'https://store.steampowered.com/bundle/99915/',
        prices: {
          CN: {
            region: 'CN',
            currency: 'CNY',
            priceMinor: 15000,
            sourceUrl: 'https://store.steampowered.com/',
            sourceLabel: 'test',
            fetchedAt: nowIso,
            validUntil,
            purchasable: true,
            isEstimated: true,
            completeItems: items.map((id, i) => ({
              packageId: 2000 + i,
              entitlementIds: [id],
              priceMinor: 1000,
              basePriceMinor: 1000,
              finalPriceMinor: 1000,
            })),
          },
        },
      },
      ...items.slice(0, 13).map((id, i) => ({
        id: `sub/s${i}`,
        entityKind: 'sub',
        steamId: 3000 + i,
        nameZh: `Standalone ${i}`,
        nameEn: `Standalone ${i}`,
        offerKind: 'fixed',
        grants: [
          {
            entitlementId: id,
            evidence: { sourceUrl: 'https://store.steampowered.com/', sourceLabel: 'test', region: 'CN', verifiedAt: nowIso, humanVerified: true },
          },
        ],
        requires: [],
        storeUrl: `https://store.steampowered.com/sub/${3000 + i}/`,
        prices: {
          CN: {
            region: 'CN',
            currency: 'CNY',
            priceMinor: 500,
            sourceUrl: 'https://store.steampowered.com/',
            sourceLabel: 'test',
            fetchedAt: nowIso,
            validUntil,
            purchasable: true,
          },
        },
      })),
    ],
  };

  const report = buildRecommendation(game, 'CN', [], items, {}, Date.parse(nowIso));
  assert.ok(report.primary);
  assert.equal(report.primary.totalMinor, 8500, 'buildRecommendation must also find exact 8500 via dynamic completeItems');
  assert.equal(report.primary.exhaustive, true);

  // Directive #3: Check buildCompleteQuotes returns completeItems and freeItems
  const qRes = buildCompleteQuotes(
    game.offers[0],
    game.offers[0].prices.CN,
    new Set(),
    { externalOffers: game.offers.map((o) => ({ id: o.id, grantIds: new Set(o.grants.map((g) => g.entitlementId)) })) },
  );
  assert.equal(qRes.completeItems.length, 15);

  // Verify non-exhaustive copy in recommend.ts, cart.ts, GamePage.tsx
  const recSrc = fs.readFileSync(path.join(ROOT, 'src/solver/recommend.ts'), 'utf8');
  const cartSrc = fs.readFileSync(path.join(ROOT, 'src/solver/cart.ts'), 'utf8');
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src/pages/GamePage.tsx'), 'utf8');
  assert.ok(recSrc.includes('最优性未经证明（达到计算上限）'));
  assert.ok(cartSrc.includes('最优性未经证明（达到计算上限）'));
  assert.ok(gpSrc.includes('最优性未经证明（达到计算上限）'));
  assert.ok(!gpSrc.includes('非确定最低价'), 'GamePage must not mention 最低价 on non-exhaustive/incomplete banners');
  const capped = solveDetailed({ owned: [], target: items, region: 'CN', currency: 'CNY', offers, maxNodes: 1 });
  assert.ok(capped);
  assert.equal(capped.exhaustive, false);
});

test('NEW-05: temporary test port 8791 removed from worker and onDemand', () => {
  const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/index.ts'), 'utf8');
  const odSrc = fs.readFileSync(path.join(ROOT, 'src/lib/onDemand.ts'), 'utf8');
  assert.ok(!/http:\/\/127\.0\.0\.1:8791/.test(workerSrc), 'worker/index.ts must not allowlist temporary port 8791');
  assert.ok(!/http:\/\/127\.0\.0\.1:8791/.test(odSrc), 'src/lib/onDemand.ts must not allowlist temporary port 8791');
});

test('NEW-06: worker checks ins.meta.changes > 0 before incrementing price_history_stats.sample_count', () => {
  const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/index.ts'), 'utf8');
  assert.ok(
    workerSrc.includes('if (!ins.meta || (ins.meta.changes ?? 0) === 0)'),
    'recordPriceSnapshotToD1 must skip stats upsert when INSERT OR IGNORE inserted 0 rows',
  );
});

test('NEW-07: extractBundleFreeItemAppIds never crosses adjacent DOM nodes', () => {
  const syntheticHtml = `
    <div class="tab_item bundle_package_item" data-ds-appid="111">
      <div class="tab_item_name">Paid Item Missing Price Div</div>
    </div>
    <div class="tab_item bundle_package_item" data-ds-appid="222">
      <div class="tab_item_name">Actually Free Item</div>
      <div class="discount_final_price">免费</div>
    </div>
    <div class="tab_item bundle_package_item" data-ds-appid="333">
      <div class="tab_item_name">Paid Item 333</div>
      <div class="discount_final_price">¥ 50.00</div>
    </div>
  `;
  const freeIds = extractBundleFreeItemAppIds(syntheticHtml);
  assert.deepEqual(freeIds, [222], 'must NEVER mark adjacent price-less paid item 111 as free');

  // Compact markup fallback (no tab_item/bundle_package_item class)
  const compactHtml = `<tr data-ds-appid="444"><td>No price</td></tr><tr data-ds-appid="555"><td class="discount_final_price">Free</td></tr>`;
  assert.deepEqual(extractBundleFreeItemAppIds(compactHtml), [555]);

  // Verify no cross-DOM regex remains in worker, bridge, or stress script
  for (const rel of ['worker/index.ts', 'scripts/local-steam-bridge.mjs', 'scripts/stress-test-200.mjs']) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(
      !code.includes('data-ds-appid="(\\d+)"[\\s\\S]{0,1800}?class="discount_final_price"'),
      `${rel} must not contain cross-DOM freeItemAppIds regex`,
    );
  }
});

test('NEW-07 regression: reversed data-ds-appid before class and game_area_purchase_game boundary (parser + bridge)', () => {
  const reversedAndBoundaryHtml = `
    <div data-ds-appid="111" class="tab_item bundle_package_item">
      <div class="tab_item_name">Paid Item Missing Price</div>
    </div>
    <div class="game_area_purchase_game">
      <div class="discount_final_price">免费</div>
    </div>
    <div data-ds-appid="222" class="tab_item bundle_package_item">
      <div class="tab_item_name">Reversed Free Item</div>
      <div class="discount_final_price">免费</div>
    </div>
    <div data-ds-appid="333" class="tab_item">
      <div class="tab_item_name">Unclosed Paid Item</div>
    <div class="game_area_purchase_game">
      <div class="discount_final_price">Free</div>
    </div>
  `;

  // Verify parser implementation directly
  assert.deepEqual(
    extractBundleFreeItemAppIds(reversedAndBoundaryHtml),
    [222],
    'parser must detect reversed data-ds-appid before class and never leak across game_area_purchase_game',
  );

  const leakOnlyHtml = `
    <div data-ds-appid="888" class="tab_item bundle_package_item">
      <div class="tab_item_name">Paid Item Without Price</div>
    </div>
    <div class="game_area_purchase_game">
      <div class="discount_final_price">免费</div>
    </div>
  `;
  assert.deepEqual(
    extractBundleFreeItemAppIds(leakOnlyHtml),
    [],
    'parser must return empty when only adjacent game_area_purchase_game has free label',
  );

  // Verify scripts/local-steam-bridge.mjs exact inline extractor directly (no server start)
  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'scripts/local-steam-bridge.mjs'), 'utf8');
  const startMarker = 'const freeItemAppIds = (() => {';
  const endMarker = '})();';
  const startIdx = bridgeSrc.indexOf(startMarker);
  assert.ok(startIdx > 0, 'bridge freeItemAppIds extractor block must exist');
  const endIdx = bridgeSrc.indexOf(endMarker, startIdx);
  assert.ok(endIdx > startIdx, 'bridge freeItemAppIds extractor block must terminate');
  const iifeExpr = bridgeSrc.slice(startIdx + 'const freeItemAppIds = '.length, endIdx + endMarker.length);
  const extractInBridge = new Function('html', `return ${iifeExpr};`);

  assert.deepEqual(
    extractInBridge(reversedAndBoundaryHtml),
    [222],
    'bridge must detect reversed data-ds-appid before class and never leak across game_area_purchase_game',
  );
  assert.deepEqual(
    extractInBridge(leakOnlyHtml),
    [],
    'bridge must return empty when only adjacent game_area_purchase_game has free label',
  );
});

test('NEW-08: migration 0003 untouched & 0004 adds version column', () => {
  const m3 = fs.readFileSync(path.join(ROOT, 'migrations/0003_search_fts5.sql'), 'utf8');
  const m4 = fs.readFileSync(path.join(ROOT, 'migrations/0004_fts5_version.sql'), 'utf8');
  assert.ok(!m3.includes('version UNINDEXED'), '0003_search_fts5.sql must match committed legacy 4-col schema');
  assert.ok(m4.includes('DROP TABLE IF EXISTS catalog_fts'));
  assert.ok(m4.includes('version UNINDEXED'));
});

test('NEW-09: Trial #820 exact lexicographical tie-break with forced offer unlocking together offer', () => {
  const res = solveDetailed({
    owned: ['I1'],
    target: ['I1', 'I2', 'I3'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'oe_5', items: ['I3', 'I0'], kind: 'fixed', price: 20, region: 'CN', currency: 'CNY' },
      { id: 'oc_4', items: ['I2', 'I4'], kind: 'together', requires: ['I0'], price: 50, region: 'CN', currency: 'CNY' },
      { id: 'od_5', items: ['I4', 'I2', 'I1'], kind: 'fixed', price: 50, region: 'CN', currency: 'CNY' },
    ],
  });
  assert.ok(res);
  assert.equal(res.cost, 70);
  assert.deepEqual(res.ids, ['od_5', 'oe_5']);
});

test('NEW-10 & Directive #6: cross-game separators + unknown tier when metadata missing', () => {
  const mkBundleGame = (title, itemAppMeta = {}, loadedDlcs = []) =>
    buildDynamicGameRecord({
      appId: 910000,
      name: 'Base Game',
      region: 'CN',
      packages: [
        {
          id: 7001,
          name: 'Base Game',
          currency: 'CNY',
          priceMinor: 10000,
          initialPriceMinor: 10000,
          discountPercent: 0,
          apps: [{ id: 910000, name: 'Base Game' }],
        },
      ],
      allDlcIds: loadedDlcs.map((d) => d.appid),
      loadedDlcs,
      itemAppMeta,
      bundles: [
        {
          id: 77701,
          title,
          officialPriceMinor: 15000,
          officialCurrency: 'CNY',
          bundleData: {
            m_bMustPurchaseAsSet: 0,
            m_nDiscountPct: 10,
            m_rgItems: [
              { m_nPackageID: 7001, m_rgIncludedAppIDs: [910000], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 7500 },
              { m_nPackageID: 7002, m_rgIncludedAppIDs: [910999], m_nBasePriceInCents: 10000, m_nFinalPriceInCents: 10000, m_nFinalPriceWithBundleDiscount: 7500 },
            ],
          },
        },
      ],
      nowIso: '2026-12-27T00:00:00.000Z',
    });

  // Cross-game title separators
  assert.equal(mkBundleGame('《真人快打11》和《真人快打X》').offers.find((o) => o.id === 'bundle/77701').editionTier, 'collection');
  assert.equal(mkBundleGame('Starship Troopers x Boltgun').offers.find((o) => o.id === 'bundle/77701').editionTier, 'collection');
  assert.equal(mkBundleGame('Ride and Mow').offers.find((o) => o.id === 'bundle/77701').editionTier, 'collection');

  // Ambiguous bundle lacking itemAppMeta -> 'unknown', NOT 'deluxe'!
  const unknownBun = mkBundleGame('Base Game Special Pack').offers.find((o) => o.id === 'bundle/77701');
  assert.equal(unknownBun.editionTier, 'unknown');
  assert.equal(getEditionTierLabel('unknown'), '版本待确认');
  assert.equal(unknownBun.contentsIncomplete, true);

  // Known single-game DLC whose subtitle contains "and" must NOT be falsely labeled 'collection'
  const singleGameAnd = mkBundleGame(
    'Guns, Love, and Tentacles',
    { 910999: { appType: 'dlc', name: 'Guns, Love, and Tentacles' } },
    [
      {
        appid: 910999,
        name: 'Guns, Love, and Tentacles',
        type: 'dlc',
        parentAppId: 910000,
        isFree: false,
        currency: 'CNY',
        priceMinor: 7500,
        initialPriceMinor: 10000,
        discountPercent: 25,
        packages: [7002],
      },
    ],
  );
  assert.notEqual(singleGameAnd.offers.find((o) => o.id === 'bundle/77701').editionTier, 'collection');
});

test('Task 6: SteamImage uses lazy loading for non-priority cards and explicit dimensions', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/SteamImage.tsx'), 'utf8');
  assert.ok(src.includes("loading={priority ? 'eager' : 'lazy'}"));
  assert.ok(src.includes('width={460}'));
  assert.ok(src.includes('height={215}'));
});
