import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDynamicGameRecord, classifyEditionTier, mergeDlcBatchIntoGame } from '../dist-qa/lib/steamParser.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
const app = { id: 77, name: 'Test World' };
const input = {
  appId: 77,
  name: app.name,
  headerImage: '',
  region: 'CN',
  packages: [],
  allDlcIds: [],
  loadedDlcs: [],
  bundles: [],
};
const pkg = {
  id: 16,
  name: app.name,
  apps: [app],
  currency: 'CNY',
  priceMinor: 500,
  initialPriceMinor: 1000,
  discountPercent: 50,
};
function bundle(ids, flag = 0) {
  return {
    id: 44,
    title: 'Test World Deluxe',
    officialCurrency: 'CNY',
    officialPriceMinor: 500,
    bundleData: {
      m_bMustPurchaseAsSet: flag,
      m_rgItems: [
        {
          m_nPackageID: 22,
          m_rgIncludedAppIDs: ids,
          m_nBasePriceInCents: 1000,
          m_nFinalPriceInCents: 600,
          m_nFinalPriceWithBundleDiscount: 500,
        },
      ],
    },
  };
}
function make(extra) {
  return buildDynamicGameRecord({ ...input, ...extra });
}
for (const name of [
  'Free Weekend',
  'Play For Free Weekend',
  '限时免费体验',
  'Free Trial',
  'Trial Version',
  'Free Week',
  'Demo',
]) {
  test('temporary access cannot grant a permanent game ' + name, () => {
    const g = make({ packages: [{ ...pkg, name: 'Test World ' + name }] });
    assert.ok(!g.offers.some((x) => x.grants.some((y) => y.entitlementId === 'app/77')));
  });
}
test('full game title ending in Part One is not a chapter of itself', () => {
  assert.equal(classifyEditionTier('A Universe Part One', 'A Universe Part One', true), 'base');
  assert.equal(classifyEditionTier('Adventure Episode 2', 'Adventure', true), 'partial');
  assert.equal(classifyEditionTier('Adventure Complete Season (Episodes 1–5)', 'Adventure', true), 'deluxe');
});
test('subscription and unknown zero do not provide a permanent base', () => {
  for (const extra of [
    { priceMinor: 0 },
    { name: 'Test World Subscription - 3 Months' },
    { name: 'Test World - 1 Month Membership' },
  ]) {
    const g = make({ packages: [{ ...pkg, ...extra }] });
    assert.ok(!g.offers.some((o) => o.prices.CN?.purchasable && o.prices.CN.priceMinor !== null));
  }
});
test('unverified upgrade cannot unlock full game by itself', () => {
  const g = make({ packages: [{ ...pkg, name: 'Test World Deluxe Upgrade' }] });
  assert.equal(buildRecommendation(g, 'CN', [], ['app/77'], {}).primary, null);
});
test('partial license does not grant the full campaign even when the app is free', () => {
  const g = make({ isFreeApp: true, packages: [{ ...pkg, name: 'Test World Chapter 1', priceMinor: 0 }] });
  assert.equal(buildRecommendation(g, 'CN', [], ['app/77'], {}).primary, null);
  assert.ok(!g.entitlements.find((e) => e.id === 'app/77').isFree);
});
test('unrelated small bundle with similar title has no grants for this game', () => {
  const g = make({ bundles: [bundle([98, 99])] });
  assert.ok(!g.offers.length);
  assert.deepEqual(getGoalTargetIds(g, 'all_dlc', []), ['app/77']);
});
test('explicit foreign parent beats title or guessed current-game assignment', () => {
  const g = make({
    itemAppMeta: { 99: { name: 'Test World Costume', appType: 'dlc', parentAppId: 90 } },
    packages: [{ ...pkg, apps: [app, { id: 99, name: 'Test World Costume' }] }],
    bundles: [bundle([77, 99])],
  });
  const e = g.entitlements.find((e) => e.appId === 99);
  assert.equal(e.isCrossGame, true);
  assert.equal(e.parentAppId, 90);
  assert.ok(!getGoalTargetIds(g, 'all_dlc', []).includes(e.id));
});
test('mixed package containing an unclassified extra cannot silently make it a DLC', () => {
  const g = make({ packages: [{ ...pkg, apps: [app, { id: 44, name: 'Test World Extra Episode' }] }] });
  assert.ok(!getGoalTargetIds(g, 'story', []).includes('app/44'));
  assert.equal(g.dataTrust, 'partial');
});
test('invalid bundle rule, duplicate package and currency discrepancy never produce a quote', () => {
  const duplicate = bundle([77]);
  duplicate.bundleData.m_rgItems.push({ ...duplicate.bundleData.m_rgItems[0] });
  duplicate.officialPriceMinor = 1000;
  for (const b of [bundle([77], 'unknown'), duplicate, { ...bundle([77]), officialCurrency: 'USD' }]) {
    const g = make({ bundles: [b] });
    assert.equal(buildRecommendation(g, 'CN', [], ['app/77'], {}).primary, null);
  }
});
test('DLC reference price cannot be attached to the first arbitrary package', () => {
  const dlc = {
    appid: 78,
    name: 'Test World DLC',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [10, 11],
    isFree: false,
    currency: 'CNY',
    priceMinor: 300,
  };
  for (const g of [
    make({ loadedDlcs: [dlc], allDlcIds: [78] }),
    mergeDlcBatchIntoGame(make({ allDlcIds: [78] }), [dlc], 'CN'),
  ]) {
    assert.ok(!g.offers.some((o) => o.id === 'sub/10' && o.prices.CN?.priceMinor === 300));
  }
});

import { readOptionPrice, parseBrowseItem } from '../dist-qa/lib/storeBrowse.js';
test('formatted amount must agree with the requested market and numeric minor units', () => {
  for (const [region, text, minor] of [
    ['TW', 'NT$ 1,039.00', 103900],
    ['TW', 'NT$ 100', 10000],
    ['CN', '¥ 19.99', 1999],
    ['JP', '¥ 1,039', 103900],
    ['EU', '9,99€', 999],
  ]) {
    const opt = { formatted_final_price: text, final_price_in_cents: String(minor) };
    assert.equal(readOptionPrice(opt, region), minor);
    assert.equal(readOptionPrice({ ...opt, final_price_in_cents: String(minor + 1) }, region), null);
    assert.equal(readOptionPrice(opt, region === 'CN' ? 'JP' : 'CN'), null);
  }
});
test('only visible base licenses can be free, never membership extras, first episode or time-limited access', () => {
  const item = {
    item_type: 0,
    id: 77,
    appid: 77,
    name: 'Universe',
    success: 1,
    visible: true,
    type: 0,
    is_free: true,
    purchase_options: [
      {
        packageid: 13,
        purchase_option_name: 'Gold Extras',
        free_with_master_sub_appid: 88,
        final_price_in_cents: '0',
      },
      {
        packageid: 14,
        purchase_option_name: 'Access',
        recurrence_info: { billing_agreement_type: 1 },
        final_price_in_cents: '2500',
      },
    ],
  };
  const parsed = parseBrowseItem(item, 77, 'CN');
  assert.equal(parsed.packages.length, 0);
  assert.equal(parsed.freeBase, true);
  assert.equal(parseBrowseItem({ ...item, name: 'Universe Episode 1' }, 77, 'CN').freeBase, false);
  assert.equal(parseBrowseItem({ ...item, free_weekend: true }, 77, 'CN').freeBase, false);
  assert.equal(parseBrowseItem({ ...item, visible: false }, 77, 'CN'), null);
  assert.equal(parseBrowseItem(item, 78, 'CN'), null);
  assert.equal(
    buildRecommendation(make({ isFreeApp: true, freeBaseVerified: true }), 'CN', [], ['app/77'], {}).primary
      .totalMinor,
    0,
  );
});
test('best quote for bundled DLC is not its standalone price', () => {
  const child = {
    id: 81,
    appid: 81,
    item_type: 0,
    type: 4,
    success: 1,
    name: 'Expansion',
    related_items: { parent_appid: 77 },
    best_purchase_option: { packageid: 45, formatted_final_price: '¥ 39.00', final_price_in_cents: '3900' },
  };
  const raw = {
    id: 77,
    appid: 77,
    name: 'Base',
    item_type: 0,
    type: 0,
    visible: true,
    success: 1,
    included_items: {
      included_apps: [child],
      included_packages: [{ item_type: 1, id: 45, success: 1, included_appids: [77, 81] }],
    },
  };
  assert.equal(parseBrowseItem(raw, 77, 'CN').children[0].priceMinor, null);
  raw.included_items.included_packages[0].included_appids = [81];
  assert.equal(parseBrowseItem(raw, 77, 'CN').children[0].priceMinor, 3900);
});

test('coming soon is not available to claim even if flagged free', () => {
  const item = {
    item_type: 0,
    id: 77,
    appid: 77,
    name: 'Future',
    success: 1,
    visible: true,
    type: 0,
    is_free: true,
    release: { is_coming_soon: true },
  };
  assert.equal(parseBrowseItem(item, 77, 'US').freeBase, false);
});
import { checkBundleEvidence } from '../dist-qa/lib/storeBrowse.js';
test('store membership discrepancies keep unlisted HTML extras visible, never silently drop restrictions', () => {
  const html = bundle([77, 99]);
  const option = { id: 44, appIds: [77], together: false, priceMinor: 500 };
  const result = checkBundleEvidence(html, option, 'CN');
  assert.ok(result.gap);
  assert.deepEqual(result.bundle.bundleData.m_rgItems[0].m_rgIncludedAppIDs, [77, 99]);
  for (const bad of [{ together: true }, { priceMinor: 499 }, { appIds: [77, 888] }])
    assert.equal(checkBundleEvidence(html, { ...option, ...bad }, 'CN').bundle, null);
});

test('passes only include explicit unique list items for this parent, never nearby advertisements or foreign IDs', () => {
  const pass = {
    appid: 78,
    name: 'Test World Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    inclusionText:
      'Season Pass includes:<ul><li>First Snow campaign add-on.</li><li>Foreign Planet</li><li>Shared Name</li></ul><h2>Buy More</h2><li>Bonus Action</li>',
  };
  const dlcs = [
    pass,
    ...['First Snow', 'Foreign Planet', 'Shared Name', 'Shared Name', 'Bonus Action'].map((title, i) => ({
      ...pass,
      inclusionText: undefined,
      name: 'Test World: ' + title,
      appid: 79 + i,
      fullgameAppId: i === 1 ? 333 : 77,
      packages: [49 + i],
    })),
  ];
  const g = make({ allDlcIds: dlcs.map((d) => d.appid), loadedDlcs: dlcs });
  assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79']);
  assert.equal(g.entitlements.find((e) => e.appId === 79).category, 'story');
  assert.equal(buildRecommendation(g, 'CN', ['app/77', 'app/78'], ['app/79'], {}).alreadySatisfied, true);
});

import { matchDlcPackage } from '../dist-qa/lib/storeBrowse.js';
test('only individually purchasable package qualifies even when an edition costs less', () => {
  const d = { appid: 9, listedPackages: [18, 19, 20], priceMinor: null };
  const p = (id, apps, n) => ({
    id,
    item_type: 1,
    visible: true,
    success: 1,
    included_appids: apps,
    purchase_options: [
      {
        packageid: id,
        purchase_option_name: 'Offer',
        final_price_in_cents: String(n * 100),
        formatted_final_price: '¥' + n + '.00',
      },
    ],
  });
  const choice = matchDlcPackage(d, [p(18, [8, 9], 30), p(19, [9], 50), p(21, [9], 12), p(20, [8], 8)], 'CN');
  assert.deepEqual(choice.packages, [19]);
  assert.equal(choice.priceMinor, 5000);
  assert.equal(matchDlcPackage(d, [p(18, [8, 9], 30)], 'CN').priceMinor, null);
});

test('a deluxe bonus pack covers only same-parent entries in the explicit contents list', () => {
  const extras = {
    appid: 78,
    name: 'Test World: Digital Deluxe Extras',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [],
    isFree: false,
    inclusionText:
      'The Deluxe Content Pack includes: <br><ul><li>Adventure Weapons Pack</li><li>Retro Skin Pack</li></ul>',
  };
  const dlcs = [
    extras,
    ...['Adventure Weapons Pack', 'Retro Skin Pack', 'Unrelated Pack'].map((title, i) => ({
      ...extras,
      inclusionText: undefined,
      name: 'Test World: ' + title,
      appid: 79 + i,
    })),
  ];
  const g = make({ allDlcIds: dlcs.map((d) => d.appid), loadedDlcs: dlcs });
  assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79', 'app/80']);
  assert.equal(buildRecommendation(g, 'CN', ['app/77', 'app/78'], ['app/79'], {}).alreadySatisfied, true);
  assert.equal(buildRecommendation(g, 'CN', ['app/77', 'app/78'], ['app/81'], {}).alreadySatisfied, false);
});

test('bullet lists under an explicit pass statement do not cause a double purchase with a Gold edition', () => {
  const pass = {
    appid: 78,
    name: 'Test World - Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    inclusionText:
      'The SEASON PASS includes two new major story arcs of three downloadable episodes each:<br>- SUNRISE: Campaign details.<br>- MOONRISE: More details.<br><br>Also sold separately:<br>- EXCLUDED: Another story',
  };
  const dlcs = [
    pass,
    ...['Sunrise', 'Moonrise', 'Excluded'].map((title, i) => ({
      ...pass,
      inclusionText: undefined,
      name: 'Test World – ' + title,
      appid: 79 + i,
      packages: [49 + i],
    })),
  ];
  const g = make({
    allDlcIds: dlcs.map((d) => d.appid),
    loadedDlcs: dlcs,
    packages: [pkg, { ...pkg, id: 17, name: 'Test World 黄金版', priceMinor: 690 }],
    passEditions: ['gold'],
  });
  assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79', 'app/80']);
  assert.equal(g.entitlements.find((e) => e.appId === 79).category, 'story');
  const t = getGoalTargetIds(g, 'story', []);
  assert.deepEqual(buildRecommendation(g, 'CN', ['app/77'], t, {}).primary.offerIds, ['sub/48']);
  assert.deepEqual(buildRecommendation(g, 'CN', [], t, {}).primary.offerIds, ['sub/17']);
  assert.equal(buildRecommendation(g, 'CN', ['app/77', 'app/78'], t, {}).alreadySatisfied, true);
});

import { extractPassEditions } from '../dist-qa/lib/steamParser.js';
test('edition headers scope affirmative claims and ignore unrelated, negative or ambiguous mentions', () => {
  assert.deepEqual(
    extractPassEditions(
      '<h1>Deluxe Edition</h1>Does not include season pass<h1>黄金版</h1>包括本体与季票<h1>More games</h1>Ultimate Edition includes season pass',
    ),
    ['gold'],
  );
  assert.deepEqual(extractPassEditions('<h1>终极版</h1>包含：本体、季票另购'), []);
});

test('impossible bundle base/final amounts and malformed component IDs fail closed', () => {
  const price = bundle([77]);
  price.bundleData.m_rgItems[0].m_nFinalPriceInCents = 1100;
  for (const b of [price, bundle([77, 0])]) {
    const g = make({ bundles: [b] });
    assert.equal(buildRecommendation(g, 'CN', [], ['app/77'], {}).primary, null);
  }
});

test('recurring DLC and unreleased content cannot force perpetual goals or a free claim', () => {
  const d = {
    appid: 78,
    name: 'World: Expansion Subscription',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [82],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
  };
  const future = {
    ...d,
    appid: 79,
    name: 'Future Story Chapter',
    comingSoon: true,
    packages: [],
    priceMinor: null,
    isFree: true,
  };
  const raw = [
    {
      id: 82,
      item_type: 1,
      visible: true,
      success: 1,
      included_appids: [78],
      purchase_options: [{ packageid: 82, recurrence_info: { billing_agreement_type: 1 } }],
    },
  ];
  const subscription = matchDlcPackage(d, raw, 'CN');
  for (const g of [
    make({ allDlcIds: [78, 79], loadedDlcs: [subscription, future] }),
    mergeDlcBatchIntoGame(make({ allDlcIds: [78, 79] }), [subscription, future], 'CN'),
  ]) {
    for (const goal of ['story', 'playable', 'all_dlc'])
      assert.deepEqual(getGoalTargetIds(g, goal, []), ['app/77']);
    assert.ok(!g.offers.some((o) => o.prices.CN?.purchasable));
    assert.ok(!g.entitlements.some((e) => e.appId === 79 && e.isFree));
    assert.equal(g.dataTrust, 'partial');
  }
});
test('package containing multiple DLC must grant all verified same-parent members, without copying a base license', () => {
  const d = {
    appid: 78,
    name: 'World: Season 9',
    appType: 'dlc',
    fullgameAppId: 77,
    listedPackages: [82],
    referenceOnly: true,
    packages: [82],
    currency: 'CNY',
    priceMinor: null,
    isFree: false,
  };
  const listed = [78, 79, 80].map((id) => ({
    item_type: 0,
    id,
    appid: id,
    type: 4,
    success: 1,
    name: 'DLC ' + id,
    related_items: { parent_appid: 77 },
  }));
  const pkg = {
    id: 82,
    item_type: 1,
    visible: true,
    success: 1,
    included_appids: [78, 79, 80],
    included_items: { included_apps: listed },
    purchase_options: [
      {
        packageid: 82,
        purchase_option_name: 'World: Season 9',
        formatted_final_price: '¥ 80.00',
        final_price_in_cents: '8000',
      },
    ],
  };
  const verified = matchDlcPackage(d, [pkg], 'CN');
  const g = make({ allDlcIds: [78, 79, 80], loadedDlcs: [verified] });
  assert.deepEqual(
    g.offers[0].grants.map((x) => x.entitlementId),
    ['app/78', 'app/79', 'app/80'],
  );
  assert.equal(buildRecommendation(g, 'CN', ['app/77'], ['app/79', 'app/80'], {}).primary.totalMinor, 8000);
  assert.equal(buildRecommendation(g, 'CN', [], ['app/79'], {}).primary, null);
  listed[1].related_items.parent_appid = 47;
  assert.equal(matchDlcPackage(d, [pkg], 'CN').priceMinor, null);
});
test('generic expansion labels, equipment and history lessons alone do not prove a story campaign', () => {
  for (const title of [
    'Farm: Harvest Expansion',
    'Expansion - World: Harvest',
    'World: China History Lessons',
    '模拟器：收割机资料片',
  ]) {
    const d = {
      appid: 78,
      name: title,
      appType: 'dlc',
      fullgameAppId: 77,
      packages: [82],
      currency: 'CNY',
      priceMinor: 250,
      isFree: false,
    };
    const g = make({ allDlcIds: [78], loadedDlcs: [d] });
    assert.deepEqual(getGoalTargetIds(g, 'story', []), ['app/77']);
    assert.ok(getGoalTargetIds(g, 'playable', []).includes('app/78'));
  }
});

test('pass lists in paragraphs and plain line breaks bind only explicitly listed same-parent products', () => {
  for (const [text, name, story] of [
    [
      'The Season Pass secures you access to a variety of additional content and exclusive perks:</p><p>The Hidden Trails expansion: complete the mystery</p><p>Other perks</p>',
      'Hidden Trails',
      true,
    ],
    ['Includes:<br />- Meadow Tractor<br />- River Ferry', 'Meadow Tractor', false],
    [
      "Year 2 Season Pass now available!<br />Pre-Purchase World\'s DLCs to be released in its 2nd year:<br />- Test World: Premium Expansion (Q4 2024)<br />- New trucks",
      'Premium Expansion',
      false,
    ],
  ]) {
    const pass = {
      appid: 78,
      name: 'Test World Season Pass',
      appType: 'dlc',
      fullgameAppId: 77,
      packages: [48],
      currency: 'CNY',
      priceMinor: 250,
      isFree: false,
      inclusionText: text,
    };
    const child = { ...pass, appid: 79, name: 'Test World: ' + name, inclusionText: undefined, packages: [49] };
    const g = make({ allDlcIds: [78, 79], loadedDlcs: [pass, child] });
    assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79']);
    if (story) assert.ok(getGoalTargetIds(g, 'story', []).includes('app/79'));
  }
});

test('batch order does not lose season membership and ambiguous members are revoked without mutating previous pages', () => {
  const d = {
    appid: 78,
    name: 'World: Year 1 Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    inclusionText: 'Includes:<br>- Harvest Expansion<br>- Bonus Machine',
  };
  const child = { ...d, appid: 79, name: 'World: Harvest Expansion', packages: [49], inclusionText: undefined };
  const before = make({ allDlcIds: [78, 79, 80], loadedDlcs: [d] });
  const after = mergeDlcBatchIntoGame(before, [child], 'CN');
  assert.deepEqual(after.entitlements.find((e) => e.appId === 78).includes, ['app/79']);
  assert.equal(before.entitlements.find((e) => e.appId === 78).includes, undefined);
  const last = mergeDlcBatchIntoGame(after, [{ ...child, appid: 80, packages: [50] }], 'CN');
  assert.ok(!last.entitlements.find((e) => e.appId === 78).includes?.includes('app/79'));
  assert.deepEqual(after.entitlements.find((e) => e.appId === 78).includes, ['app/79']);
});

test('a scoped premium expansion list and a season list must not interchange their DLC', () => {
  const pass = {
    appid: 78,
    name: 'World Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    inclusionText:
      'Upgrade with the Season Pass, which includes:<br><br>- The Frozen Coast Expansion: A story campaign.<br>- Sea Raid Expansion: New quests.',
  };
  const dlcs = [
    pass,
    ...['The Frozen Coast', 'Sea Raid', 'Final Horizon'].map((title, i) => ({
      ...pass,
      appid: 79 + i,
      name: 'World - ' + title,
      packages: [49 + i],
      inclusionText: undefined,
      storyEvidence: true,
    })),
  ];
  const g = make({
    loadedDlcs: dlcs,
    allDlcIds: dlcs.map((d) => d.appid),
    packages: [pkg, { ...pkg, id: 17, name: 'World 高级版' }],
    expansionEditions: [{ edition: 'premium', name: 'Final Horizon' }],
  });
  assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79', 'app/80']);
  assert.deepEqual(
    g.offers.find((o) => o.id === 'sub/17').grants.map((m) => m.entitlementId),
    ['app/77', 'app/81'],
  );
  assert.ok(getGoalTargetIds(g, 'story', []).includes('app/81'));
});
test('declarative pass headings bind listed campaigns without treating surrounding prose as other grants', () => {
  const pass = {
    appid: 78,
    name: 'World Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    inclusionText:
      'World Season Pass featuring new characters, missions, and more:<br><br>Space Voyage<br>Explore the stars.<br><br>New Hunter<br>Rescue your friend.',
  };
  const dlcs = [
    pass,
    ...['Space Voyage', 'New Hunter', 'Explore'].map((title, i) => ({
      ...pass,
      appid: 79 + i,
      name: title,
      packages: [i + 49],
      inclusionText: undefined,
    })),
  ];
  const g = make({ allDlcIds: dlcs.map((d) => d.appid), loadedDlcs: dlcs });
  assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79', 'app/80']);
});

import { extractExpansionEditions, declaredSeasonGrant, storyEvidence } from '../dist-qa/lib/steamParser.js';
test('store description must affirm a named expansion or a pass for the same game', () => {
  const markup =
    '<h1>Premium Edition</h1><p>Includes:</p><p>- Base game</p><p>- The Golden Isles Expansion, with new quests</p><h1>Reviews</h1><p>- Other Expansion</p>';
  assert.deepEqual(extractExpansionEditions(markup), [{ edition: 'premium', name: 'The Golden Isles' }]);
  assert.deepEqual(
    extractExpansionEditions('<h1>Premium Edition</h1>Not included: - The Golden Isles Expansion'),
    [],
  );
  assert.equal(
    declaredSeasonGrant('The story continues, included in the Blue World Season Pass.', 'Blue World'),
    true,
  );
  assert.equal(declaredSeasonGrant('Not included in the Blue World Season Pass.', 'Blue World'), false);
  assert.equal(
    declaredSeasonGrant('The story continues, included in the Blue World Season Pass.', 'World'),
    false,
  );
  assert.equal(storyEvidence('Embark on a new adventure in the expansion.'), true);
});
test('a currency starter pack is not required for playable content, and an edition with no explicit members cannot be trusted as a standard edition', () => {
  const d = {
    appid: 78,
    name: 'World Premium Starter Pack',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    shortDescription: 'Includes bonus weapons and 3000 credits.',
  };
  const g = make({ allDlcIds: [78], loadedDlcs: [d], packages: [{ ...pkg, name: 'World Twilight Edition' }] });
  assert.deepEqual(getGoalTargetIds(g, 'playable', []), ['app/77']);
  assert.equal(g.offers[0].contentsIncomplete, true);
});

test('a pass continuing the main story remains a target when the Store supplies English wording', () => {
  const d = {
    appid: 78,
    name: 'World Year 1 Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    shortDescription: 'Two adventures continuing the main story, cosmetics and early access to new classes.',
  };
  const g = make({ allDlcIds: [78], loadedDlcs: [d] });
  assert.ok(getGoalTargetIds(g, 'story', []).includes('app/78'));
});

test('a confirmed free DLC keeps its own claim route when its only package is a paid collection', () => {
  const d = {
    appid: 78,
    name: 'Free Episode',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [16],
    currency: null,
    priceMinor: null,
    isFree: true,
  };
  const g = make({
    allDlcIds: [78],
    loadedDlcs: [d],
    packages: [{ ...pkg, apps: [app, { id: 78, name: d.name }] }],
  });
  const p = buildRecommendation(g, 'CN', ['app/77'], ['app/78'], {}).primary;
  assert.equal(p.totalMinor, 0);
  assert.equal(p.freeOffers[0].offer.steamId, 78);
  assert.equal(g.offers.find((x) => x.id === 'sub/16').prices.CN.priceMinor, 500);
});
test('additional installment and free epilogue are story, optional digital art upgrade is separate', () => {
  const dlcs = ['Reveals the truth', 'Side episode', 'Collector'].map((name, i) => ({
    appid: 78 + i,
    name,
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [],
    currency: null,
    priceMinor: null,
    isFree: false,
  }));
  dlcs[0].shortDescription = '这款游戏的资料片交织出另一段故事。';
  dlcs[1].shortDescription = '本篇没有描绘的角色命运会如何？';
  dlcs[2].name = '数字典藏包';
  dlcs[2].shortDescription = '揭开游戏本体未能诉说的故事。';
  dlcs[2].mediaExtras = true;
  const g = make({ allDlcIds: [78, 79, 80], loadedDlcs: dlcs });
  assert.deepEqual(getGoalTargetIds(g, 'story', []), ['app/77', 'app/78', 'app/79']);
  assert.ok(!getGoalTargetIds(g, 'playable', []).includes('app/80'));
  assert.ok(getGoalTargetIds(g, 'all_dlc', []).includes('app/80'));
  assert.ok(
    storyEvidence('Discover the ultimate fate of your friends in this additional installment of their saga.'),
  );
  assert.ok(storyEvidence('A free additional episode for every player.'));
});
test('season pass blocks and numbered expansion paragraphs link same-game members, excluding footnotes', () => {
  const sample = {
    appid: 78,
    name: 'Test World Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
  };
  for (const [text, names] of [
    [
      'Purchase a season pass and get access to the following additional content. <br><br>Lost Footage Vol. 1<br>- Bedroom<br><br>The Last Journey<br><br>Note: future plans.',
      ['Lost Footage Vol.1', 'The Last Journey'],
    ],
    [
      '<p>Includes the 2 official expansions:</p><p>• Sea Islands: Uncover dark secrets in the archipelago.</p><p>• Meadow Land: More scenery.</p>',
      ['Test World Sea Islands', 'Test World Meadow Land'],
    ],
  ]) {
    const dlcs = [
      { ...sample, inclusionText: text },
      ...names.map((name, i) => ({ ...sample, appid: 79 + i, name, packages: [56 + i] })),
    ];
    const g = make({ allDlcIds: [78, 79, 80], loadedDlcs: dlcs });
    assert.deepEqual(g.entitlements.find((e) => e.appId === 78).includes, ['app/79', 'app/80']);
  }
});

test('a story-bearing pass cannot become an empty story goal when child categories are uncertain', () => {
  const pass = {
    appid: 78,
    name: 'Test World Season Pass',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
    shortDescription: 'Two new story missions',
    inclusionText: 'Includes:<br>- Lost City<br>- Campaign Skins',
  };
  const g = make({
    allDlcIds: [78, 79],
    loadedDlcs: [
      pass,
      { ...pass, appid: 79, name: 'Lost City', packages: [50], shortDescription: '', inclusionText: undefined },
    ],
  });
  const goal = getGoalTargetIds(g, 'story', []);
  assert.ok(goal.length > 1);
  assert.equal(buildRecommendation(g, 'CN', ['app/77'], goal, {}).alreadySatisfied, false);
});
test('an unknown narrative scope must not claim confirmed coverage on a base-only story result', () => {
  const item = {
    appid: 78,
    name: 'The Other Lands',
    appType: 'dlc',
    fullgameAppId: 77,
    packages: [48],
    currency: 'CNY',
    priceMinor: 250,
    isFree: false,
  };
  const g = make({ allDlcIds: [78], loadedDlcs: [item], packages: [pkg] });
  const r = buildRecommendation(g, 'CN', ['app/77'], getGoalTargetIds(g, 'story', []), {});
  assert.equal(r.hasIncompleteCoverage, true);
});

test('preloaded description hints survive the later DLC batch, but never override a foreign parent', () => {
  const world = {
    ...pkg,
    name: 'World GOTY',
    apps: [app, { id: 78, name: 'Outer Territories' }, { id: 79, name: 'Other' }],
  };
  const g = make({
    allDlcIds: [78],
    packages: [world],
    itemAppMeta: {
      78: { appType: 'dlc', parentAppId: 77, storyEvidence: true },
      79: { appType: 'dlc', parentAppId: 900, storyEvidence: true },
    },
  });
  const after = mergeDlcBatchIntoGame(
    g,
    [
      {
        appid: 78,
        name: 'Outer Territories',
        appType: 'dlc',
        fullgameAppId: 77,
        isFree: false,
        packages: [49],
        currency: 'CNY',
        priceMinor: 200,
      },
    ],
    'CN',
  );
  for (const view of [g, after]) assert.deepEqual(getGoalTargetIds(view, 'story', []), ['app/77', 'app/78']);
});
