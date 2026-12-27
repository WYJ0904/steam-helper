import assert from 'node:assert/strict';
import { test } from 'node:test';
import { solveShoppingCart } from '../dist-qa/solver/cart.js';

const NOW_ISO = '2026-12-27T00:00:00Z';
const VALID_UNTIL = '2027-01-01T00:00:00Z';

function makeGame(appId, name, priceMinor, extraOffers = []) {
  return {
    appId,
    slug: `app-${appId}`,
    nameZh: name,
    nameEn: name,
    aliases: [],
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2025',
    shortSummary: '',
    headerImage: '',
    imageAttribution: '',
    storeUrl: `https://store.steampowered.com/app/${appId}/`,
    catalogVerifiedAt: NOW_ISO,
    supportedRegions: ['CN'],
    baseEntitlementId: `app/${appId}`,
    caveats: [],
    entitlements: [
      { id: `app/${appId}`, appId, nameZh: name, nameEn: name, category: 'base', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
    ],
    offers: [
      {
        id: `sub/${appId}0`,
        entityKind: 'sub',
        steamId: appId * 10,
        nameZh: `${name} 标准版`,
        nameEn: name,
        offerKind: 'fixed',
        grants: [{ entitlementId: `app/${appId}`, evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } }],
        requires: [],
        storeUrl: `https://store.steampowered.com/app/${appId}/`,
        prices: {
          CN: { region: 'CN', currency: 'CNY', priceMinor, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: VALID_UNTIL, purchasable: true },
        },
      },
      ...extraOffers,
    ],
  };
}

test('Task 4: cross-game fixed collection deduplicates purchases across multiple games', () => {
  const sharedFixed = {
    id: 'bundle/9001',
    entityKind: 'bundle',
    steamId: 9001,
    nameZh: 'AB 双作典藏套装',
    nameEn: 'AB Double Pack',
    offerKind: 'together',
    grants: [
      { entitlementId: 'app/101', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
      { entitlementId: 'app/102', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
    ],
    requires: [],
    storeUrl: 'https://store.steampowered.com/bundle/9001/',
    prices: {
      CN: { region: 'CN', currency: 'CNY', priceMinor: 12000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: VALID_UNTIL, purchasable: true },
    },
  };
  const gA = makeGame(101, 'Game A', 10000, [sharedFixed]);
  const gB = makeGame(102, 'Game B', 8000, [sharedFixed]);

  const report = solveShoppingCart(
    [
      { game: gA, directOwnedIds: [], targetIds: ['app/101'] },
      { game: gB, directOwnedIds: [], targetIds: ['app/102'] },
    ],
    'CN',
    'budget',
    {},
    Date.parse('2026-12-27T01:00:00Z'),
  );
  assert.equal(report.lines.length, 1);
  assert.equal(report.lines[0].offerId, 'bundle/9001');
  assert.equal(report.confirmedTotalMinor, 12000);
  assert.equal(report.checkoutEstimatedMinor, 0);
  assert.equal(report.separateTotalMinor, 18000);
  assert.equal(report.savedByCrossGameMinor, 6000);
  assert.deepEqual(report.crossGameOfferIds, ['bundle/9001']);
});

test('Task 4: budget priority picks cheaper checkout-only complete bundle while complete_content prefers confirmed fixed price', () => {
  const sharedComplete = {
    id: 'bundle/9002',
    entityKind: 'bundle',
    steamId: 9002,
    nameZh: 'AB 集齐一套捆绑包',
    nameEn: 'AB Complete Bundle',
    offerKind: 'complete',
    grants: [
      { entitlementId: 'app/201', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
      { entitlementId: 'app/202', evidence: { sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true } },
    ],
    requires: [],
    storeUrl: 'https://store.steampowered.com/bundle/9002/',
    prices: {
      CN: {
        region: 'CN',
        currency: 'CNY',
        priceMinor: 9000,
        sourceUrl: '',
        sourceLabel: 't',
        fetchedAt: NOW_ISO,
        validUntil: VALID_UNTIL,
        purchasable: true,
        isEstimated: true,
        completeItems: [
          { packageId: 2010, entitlementIds: ['app/201'], priceMinor: 4500, basePriceMinor: 10000, finalPriceMinor: 10000 },
          { packageId: 2020, entitlementIds: ['app/202'], priceMinor: 4500, basePriceMinor: 10000, finalPriceMinor: 10000 },
        ],
      },
    },
  };
  const gA = makeGame(201, 'Game 201', 6000, [sharedComplete]);
  const gB = makeGame(202, 'Game 202', 6000, [sharedComplete]);

  const budget = solveShoppingCart(
    [
      { game: gA, directOwnedIds: [], targetIds: ['app/201'] },
      { game: gB, directOwnedIds: [], targetIds: ['app/202'] },
    ],
    'CN',
    'budget',
    {},
    Date.parse('2026-12-27T01:00:00Z'),
  );
  assert.equal(budget.lines[0].offerId, 'bundle/9002');
  assert.equal(budget.confirmedTotalMinor, 0);
  assert.equal(budget.checkoutEstimatedMinor, 9000);
  assert.equal(budget.checkoutOnlyLines.length, 1);

  const complete = solveShoppingCart(
    [
      { game: gA, directOwnedIds: [], targetIds: ['app/201'] },
      { game: gB, directOwnedIds: [], targetIds: ['app/202'] },
    ],
    'CN',
    'complete_content',
    {},
    Date.parse('2026-12-27T01:00:00Z'),
  );
  assert.equal(complete.confirmedTotalMinor, 12000);
  assert.equal(complete.checkoutEstimatedMinor, 0);
  assert.equal(complete.checkoutOnlyLines.length, 0);
  assert.deepEqual(complete.lines.map((l) => l.offerId).sort(), ['sub/2010', 'sub/2020']);
});

test('Task 4 regression: 20-item dynamic CTS bundle counts only remaining 4 items (4800, not 19200) and keeps confirmed separate', () => {
  const mkEv = () => ({ sourceUrl: '', sourceLabel: 't', region: 'CN', verifiedAt: NOW_ISO, humanVerified: true });
  const ids16 = Array.from({ length: 16 }, (_, i) => `app/${501 + i}`);
  const ids4 = Array.from({ length: 4 }, (_, i) => `app/${517 + i}`);
  const all20 = [...ids16, ...ids4];

  const cts20 = {
    id: 'bundle/9020',
    entityKind: 'bundle',
    steamId: 9020,
    nameZh: '20项动态 CTS 捆绑包',
    nameEn: '20-Item Dynamic CTS Bundle',
    offerKind: 'complete',
    grants: all20.map((id) => ({ entitlementId: id, evidence: mkEv() })),
    requires: [],
    storeUrl: 'https://store.steampowered.com/bundle/9020/',
    prices: {
      CN: {
        region: 'CN',
        currency: 'CNY',
        priceMinor: 19200, // 16 * 900 (14400) + 4 * 1200 (4800) = 19200 full bundle price
        sourceUrl: '',
        sourceLabel: 't',
        fetchedAt: NOW_ISO,
        validUntil: VALID_UNTIL,
        purchasable: true,
        isEstimated: true,
        completeItems: [
          ...ids16.map((id, i) => ({
            packageId: 5010 + i,
            entitlementIds: [id],
            priceMinor: 900,
            basePriceMinor: 1000,
            finalPriceMinor: 1000,
          })),
          ...ids4.map((id, i) => ({
            packageId: 5170 + i,
            entitlementIds: [id],
            priceMinor: 1200,
            basePriceMinor: 1500,
            finalPriceMinor: 1500,
          })),
        ],
      },
    },
  };

  const gameA = {
    ...makeGame(501, 'Game 501', 99999),
    entitlements: ids16.map((id, i) => ({
      id,
      appId: 501 + i,
      nameZh: `A Item ${i}`,
      nameEn: `A Item ${i}`,
      category: i === 0 ? 'base' : 'story',
      evidence: mkEv(),
    })),
    offers: [
      {
        id: 'sub/pack16',
        entityKind: 'sub',
        steamId: 5016,
        nameZh: '前16项固定特惠包',
        nameEn: 'First 16 Fixed Pack',
        offerKind: 'fixed',
        grants: ids16.map((id) => ({ entitlementId: id, evidence: mkEv() })),
        requires: [],
        storeUrl: 'https://store.steampowered.com/sub/5016/',
        prices: {
          CN: { region: 'CN', currency: 'CNY', priceMinor: 8000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: VALID_UNTIL, purchasable: true },
        },
      },
      cts20,
    ],
  };

  const gameB = {
    ...makeGame(517, 'Game 517', 99999),
    entitlements: ids4.map((id, i) => ({
      id,
      appId: 517 + i,
      nameZh: `B Item ${i}`,
      nameEn: `B Item ${i}`,
      category: i === 0 ? 'base' : 'story',
      evidence: mkEv(),
    })),
    offers: [
      {
        id: 'sub/rem4',
        entityKind: 'sub',
        steamId: 5174,
        nameZh: '后4项固定包',
        nameEn: 'Remaining 4 Fixed Pack',
        offerKind: 'fixed',
        grants: ids4.map((id) => ({ entitlementId: id, evidence: mkEv() })),
        requires: [],
        storeUrl: 'https://store.steampowered.com/sub/5174/',
        prices: {
          CN: { region: 'CN', currency: 'CNY', priceMinor: 6000, sourceUrl: '', sourceLabel: 't', fetchedAt: NOW_ISO, validUntil: VALID_UNTIL, purchasable: true },
        },
      },
      cts20,
    ],
  };

  const report = solveShoppingCart(
    [
      { game: gameA, directOwnedIds: [], targetIds: ids16 },
      { game: gameB, directOwnedIds: [], targetIds: ids4 },
    ],
    'CN',
    'budget',
    {},
    Date.parse('2026-12-27T01:00:00Z'),
  );

  // Optimal sequence: buy sub/pack16 (8000 confirmed) first, then bundle/9020 pays only 4 remaining items (4800 checkout_only)!
  assert.deepEqual(report.lines.map((l) => l.offerId), ['sub/pack16', 'bundle/9020']);
  assert.equal(report.confirmedTotalMinor, 8000, 'confirmed total must contain ONLY the fixed offer');
  assert.equal(report.checkoutEstimatedMinor, 4800, 'checkout estimate must reflect ONLY the 4 remaining items (4800), NOT full 19200');
  assert.equal(report.combinedTotalMinor, 12800);
  assert.equal(report.lines[1].priceMinor, 4800);
  assert.equal(report.lines[1].priceCertainty, 'checkout_only');
  assert.equal(report.checkoutOnlyLines.length, 1);
  assert.equal(report.checkoutOnlyLines[0].priceMinor, 4800);
  assert.equal(report.separateTotalMinor, 14000);
  assert.equal(report.savedByCrossGameMinor, 1200);
});
