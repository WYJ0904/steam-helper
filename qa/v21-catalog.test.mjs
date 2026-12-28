import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBrowseItem } from '../dist-qa/lib/storeBrowse.js';
import * as large from '../dist-qa/lib/largeStore.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
const opt = (packageid, price, name) => ({
  packageid,
  purchase_option_name: name,
  final_price_in_cents: String(price),
  formatted_final_price: '¥' + (price / 100).toFixed(2),
});
const sub = (id, ...included_appids) => ({ id, item_type: 1, success: 1, visible: true, included_appids });
const app = (id, name, parent_appid, type = 0) => ({
  id,
  appid: id,
  name,
  type,
  item_type: 0,
  success: 1,
  visible: true,
  related_items: { parent_appid },
});
const host = {
  ...app(100, 'Series Home'),
  purchase_options: [opt(201, 3000, 'Story A'), opt(202, 7000, 'Story B'), opt(203, 100, 'Credits')],
  included_items: {
    included_apps: [app(101, 'A', 100), app(102, 'B', 100), app(103, 'Credits', 100, 4)],
    included_packages: [sub(201, 101), sub(202, 102), sub(203, 103)],
  },
};
test('a multi-title launcher must expose licensed children instead of an unpriced invented parent', () => {
  const parsed = parseBrowseItem(host, 100, 'CN');
  assert.deepEqual(parsed.launcherIds, [101, 102]);
});
test('a sibling sold in an ordinary collection is not evidence for a launcher', () => {
  const sibling = {
    ...host,
    purchase_options: [opt(200, 2000, 'Deluxe')],
    included_items: {
      included_apps: [app(101, 'Other'), app(102, 'Extra')],
      included_packages: [sub(200, 100, 101, 102)],
    },
  };
  assert.deepEqual(parseBrowseItem(sibling, 100, 'CN').launcherIds, []);
});

import { solveDetailed } from '../dist-qa/solver/solve.js';
test('large checkout resolves overlapping sets, individual sales and the base license without a node-limit estimate', () => {
  const list = Array.from({ length: 72 }, (_, i) => 'item' + i);
  const common = { region: 'CN', currency: 'CNY', requires: ['base'] };
  const standalone = list.map((x, i) => ({
    ...common,
    id: 'a' + i,
    kind: 'fixed',
    price: i % 3 === 0 ? 50 : 100,
    items: [x],
  }));
  const bundles = Array.from({ length: 12 }, (_, i) => {
    const items = list.slice(i * 6, i * 6 + 6);
    return {
      ...common,
      id: 'm' + i,
      items,
      kind: 'complete',
      price: null,
      completeItems: items.map((x) => ({ items: [x], price: 80 })),
    };
  });
  const input = {
    catalogBase: 'base',
    region: 'CN',
    currency: 'CNY',
    owned: [],
    target: ['base', ...list],
    offers: [
      { ...common, requires: [], id: 'base', kind: 'fixed', price: 800, items: ['base'] },
      ...standalone,
      ...bundles,
    ],
  };
  const result = solveDetailed(input);
  assert.equal(result.cost, 800 + 12 * (2 * 50 + 4 * 80));
  assert.equal(result.exhaustive, true);
  assert.equal(
    result.stepPrices.reduce((s, p) => s + p, 0),
    result.cost,
  );
});

test('explicit gameplay additions outrank incidental art and lore in Store copy', () => {
  const cat = (name, description = '') => large.largeCategory({ name, description, type: 4 });
  assert.equal(cat('Season 9: Winter', '包含独占涂装和新载具'), 'gameplay');
  assert.equal(cat('Weapon Pack', '附赠武器迷彩'), 'gameplay');
  assert.equal(cat('Rainy Seasons', '模拟市民用天气讲述全新的故事'), 'gameplay');
  assert.equal(cat('A Dark Chapter', '杀手与逃生者'), 'gameplay');
  assert.equal(cat('Summer Beats', '流行电台内含 16 首歌曲'), 'audio_art');
  assert.equal(cat('Tailor Pack 13'), 'cosmetic');
  assert.equal(cat('Hero Pack', 'Enjoy two new heists!'), 'story');
  assert.equal(cat('Shirts 套件包', '外观、造型'), 'cosmetic');
  assert.equal(cat('Mystery', '开始你的调查，揭开小镇背后的谜团。'), 'story');
});
const parse = (d) => large.listedApp(d, d.id, 'CN');
const build = (main, items, bundles = []) =>
  large.buildStoreGame({
    main: parse(main),
    items: items.map(parse),
    region: 'CN',
    timestamp: 100000,
    listedIds: items.map((x) => x.id),
    bundles,
  });
test('refreshes linked DLC price only on verified parent links, keeping other games separate', () => {
  const main = {
    ...app(400, 'City'),
    included_items: {
      included_apps: [
        app(401, 'A', 400, 4),
        app(402, 'B', 400, 4),
        app(403, 'Other', 900, 4),
        app(404, 'Suite', 400),
      ],
    },
  };
  assert.deepEqual(large.linkedDlcIds(parse(main), [], [401]), [402]);
});
test('do not reconcile contradictory price evidence by keeping the cheaper or first price', () => {
  const main = {
    ...app(400, 'City'),
    purchase_options: [opt(23, 100, 'Pack')],
    included_items: { included_packages: [sub(23, 400, 401)] },
  };
  const item = {
    ...app(401, 'A', 400, 4),
    purchase_options: [opt(23, 200, 'Pack')],
    included_items: main.included_items,
  };
  const game = build(main, [item]);
  assert.equal(
    game.offers.some((o) => o.id === 'sub/23'),
    false,
  );
  assert.ok(game.evidenceGaps.some((s) => /不一致/.test(s)));
});
test('a trial, hidden currency and future included content never inflate the DLC count', () => {
  const primary = parse(app(100, 'The Parent'));
  const children = [
    {
      ...app(201, 'Festival', 100, 4),
      purchase_options: [opt(21, 1000, 'Season')],
      release: { is_coming_soon: true },
    },
    app(202, 'Free Trial', 100, 4),
    app(203, '10 Coins', 100, 4),
    app(204, 'Racing', 100, 4),
    app(205, 'OST', 100, 11),
  ];
  assert.deepEqual(
    large.membershipStats(primary, children.map(parse), [201, 202, 203, 204, 204, 205]).verifiedIds,
    [204],
  );
});
test('multiple titles have distinct rights, and a free game cannot grant paid campaign access', () => {
  const hub = parse(host);
  const titles = [
    { ...app(101, 'A', 100), is_free: true },
    {
      ...app(102, 'B', 100),
      purchase_options: [opt(202, 7000, 'B')],
      included_items: { included_packages: [sub(202, 102)] },
    },
  ].map(parse);
  const extra = parse({
    ...app(104, 'A Special', 100, 4),
    related_items: { parent_appid: 100, dlc_parent_appids: [101] },
  });
  const launcher = large.buildLauncher(
    { main: hub, items: [extra], bundles: [], region: 'CN', timestamp: 100000, listedIds: [104] },
    titles,
  );
  assert.deepEqual(getGoalTargetIds(launcher, 'story', []), []);
  const [a, b] = launcher.storeScope.titles;
  assert.equal(a.offers[0].prices.CN.priceMinor, 0);
  assert.equal(
    b.entitlements.some((x) => x.id === 'app/104'),
    false,
  );
  assert.equal(
    buildRecommendation(b, 'CN', ['app/100', 'app/101'], getGoalTargetIds(b, 'story', []), {}, 100000).primary
      .totalMinor,
    7000,
  );
});

import { searchIntent, scoreTitle } from '../dist-qa/lib/searchIntent.js';
import { selectProduct, changeOwned } from '../dist-qa/solver/catalogSelection.js';
test('COD and traditional series titles outrank incidental substring matches', () => {
  for (const q of ['COD', '決勝時刻', '使命召喚', 'ＣＯＤ'])
    assert.ok(scoreTitle(searchIntent(q), 'Call of Duty®') > scoreTitle(searchIntent(q), 'CODA'), q);
  assert.ok(
    scoreTitle(searchIntent('天際線'), 'Cities: Skylines') >
      scoreTitle(searchIntent('天際線'), 'Cities: Skylines II'),
  );
});
test('a full edition blocked after a base purchase must also be excluded later in a multi-step checkout', () => {
  const common = { region: 'CN', currency: 'CNY', kind: 'fixed' };
  const offers = [
    { ...common, id: 'starter', items: ['base', 'side'], price: 1000 },
    { ...common, id: 'full', items: ['base', 'bonus'], price: 800, blockedBy: 'base' },
    { ...common, id: 'upgrade', items: ['bonus'], price: 1100, requires: ['base'] },
    { ...common, id: 'extra', items: ['side'], price: 200, requires: ['base'] },
  ];
  for (const catalogBase of [undefined, 'base']) {
    const input = { ...common, target: ['base', 'bonus', 'side'], offers, catalogBase };
    assert.equal(solveDetailed({ ...input, owned: ['base', 'side'] }).cost, 1100);
    assert.equal(solveDetailed({ ...input, owned: [] }).cost, 1000);
    assert.equal(solveDetailed({ ...input, owned: [], offers: offers.slice(0, 2) }).ids[0], 'full');
  }
});
test('edition change does not erase individually selected DLC or another year pass', () => {
  const grant = (id, ...xs) => ({ id, grants: xs.map((entitlementId) => ({ entitlementId })) });
  const basic = grant('standard', 'main'),
    premium = grant('premium', 'main', 'bonus'),
    pass = grant('pass', 'level', 'hat');
  const g = { baseEntitlementId: 'main', entitlements: [] };
  let s = { ownedIds: ['hat'], goal: 'playable', customTargetIds: [] };
  s = selectProduct(g, s, premium);
  s = selectProduct(g, s, pass);
  s = changeOwned(s, 'other');
  s = selectProduct(g, s, basic);
  assert.deepEqual([...s.ownedIds].sort(), ['hat', 'level', 'main', 'other']);
  s = selectProduct(g, s, pass);
  assert.deepEqual(s.ownedIds.sort(), ['hat', 'main', 'other']);
  s = selectProduct(g, s, null);
  assert.deepEqual(s.ownedIds, []);
});

// Straight exhaustive enumeration for small carts. No solver pruning,
// preselected packs, shared price routine or production eligibility helper.
function enumerateAll(input) {
  const memo = new Map();
  function visit(owned) {
    if (input.target.every((k) => owned.has(k))) return 0;
    const key = [...owned].sort().join('|');
    if (memo.has(key)) return memo.get(key);
    let best = Infinity;
    for (const o of input.offers) {
      if (o.requires?.some((k) => !owned.has(k)) || owned.has(o.blockedBy)) continue;
      if (o.kind === 'together' && o.items.some((k) => owned.has(k))) continue;
      const extra = o.items.filter((k) => !owned.has(k));
      if (!extra.length) continue;
      let cost = o.price;
      if (o.kind === 'complete') {
        cost = o.completeItems.reduce((s, g) => s + (g.items.some((k) => !owned.has(k)) ? g.price : 0), 0);
        if (!cost && extra.some((x) => !o.freeItems?.includes(x))) continue;
      }
      best = Math.min(best, cost + visit(new Set([...owned, ...extra])));
    }
    memo.set(key, best);
    return best;
  }
  return visit(new Set(input.owned));
}
test('catalog checkout vs 3000 independent exhaustive carts with partial, overlapping and zero-tail packages', () => {
  let seed = 218620;
  const rand = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
  for (let t = 0; t < 3000; t++) {
    const items = ['base', ...Array.from({ length: rand(5) + 2 }, (_, i) => 'd' + i)];
    const owned = items.filter(() => !rand(4));
    const target = items.filter((k, i) => !i || rand(2));
    const input = { owned, target, catalogBase: 'base', region: 'CN', currency: 'CNY', offers: [] };
    const add = (kind, keys, price, extra = {}) =>
      input.offers.push({
        kind,
        items: keys,
        price,
        id: 'o' + input.offers.length,
        requires: keys.includes('base') ? [] : ['base'],
        currency: 'CNY',
        region: 'CN',
        ...extra,
      });
    for (const key of items) if (key === 'base' || rand(5)) add('fixed', [key], rand(20) + 1);
    for (let i = 0; i < 7; i++) {
      let keys = items.filter(() => !rand(2));
      if (keys.length < 2) continue;
      const ty = rand(4);
      if (ty < 2)
        add(
          ty ? 'together' : 'fixed',
          keys,
          rand(42) + 1,
          !ty && keys.includes('base') && !rand(2) ? { blockedBy: 'base' } : {},
        );
      else {
        const completeItems = [];
        for (let j = 0; j < keys.length; ) {
          const n = rand(5) ? 1 : 2;
          completeItems.push({ items: keys.slice(j, j + n), price: rand(11) });
          j += n;
        }
        if (completeItems.some((g) => g.price > 0)) add('complete', keys, null, { completeItems });
      }
    }
    const expected = enumerateAll(input);
    const result = solveDetailed(input);
    assert.equal(result?.cost ?? Infinity, expected, JSON.stringify({ t, input, result, expected }));
    if (result) assert.equal(result.exhaustive, true);
  }
});
test('bundle copy mentioning a soundtrack never turns the gameplay expansion into a soundtrack', () => {
  const x = {
    type: 4,
    name: 'Race Pack',
    summary: '举办精彩的赛车比赛。',
    description: '举办精彩的赛车比赛。该扩展包包含在组合中，另含 Car Radio。',
  };
  assert.equal(large.largeCategory(x), 'gameplay');
});

test('a cross-game DLC bundle requires each absent parent even if our active title is cheaper', () => {
  const main = {
    ...app(400, 'City'),
    purchase_options: [opt(1, 100, 'City')],
    included_items: { included_packages: [sub(1, 400)] },
  };
  const dlc = {
    ...app(401, 'Model', 400, 4),
    purchase_options: [
      opt(2, 300, 'Model'),
      { ...opt(3, 200, 'Two games'), packageid: undefined, bundleid: 3, must_purchase_as_set: false },
    ],
    included_items: {
      included_apps: [app(402, 'Another model', 600, 4)],
      included_packages: [sub(2, 401)],
      included_bundles: [{ id: 3, success: 1, item_type: 2, included_appids: [401, 402] }],
    },
  };
  const group = (id, ...members) => ({
    m_nPackageID: id,
    m_rgIncludedAppIDs: members,
    m_nBasePriceInCents: 300,
    m_nFinalPriceInCents: 300,
    m_nFinalPriceWithBundleDiscount: 100,
  });
  const g = build(
    main,
    [dlc],
    [{ id: 3, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: [group(2, 401), group(4, 402)] } }],
  );
  const value = (initial) => buildRecommendation(g, 'CN', initial, ['app/401'], {}, 100000).primary.totalMinor;
  assert.equal(value(['app/400']), 300);
  assert.equal(value(['app/400', 'app/600']), 200);
  assert.equal(value(['app/400', 'app/600', 'app/402']), 100);
});
test('opaque rights disclosed only under the exact same package in a set are not another game or a second charge', () => {
  const main = {
    ...app(400, 'City'),
    purchase_options: [opt(1, 100, 'City')],
    included_items: { included_packages: [sub(1, 400)] },
  };
  const dlc = {
    ...app(401, 'Pack', 400, 4),
    purchase_options: [
      opt(2, 300, 'Pack'),
      { ...opt(3, 200, 'Together'), packageid: undefined, bundleid: 3, must_purchase_as_set: false },
    ],
    included_items: {
      included_packages: [sub(2, 401)],
      included_bundles: [{ id: 3, success: 1, item_type: 2, included_appids: [401, 402] }],
    },
  };
  const group = (id, ...members) => ({
    m_nPackageID: id,
    m_rgIncludedAppIDs: members,
    m_nBasePriceInCents: 300,
    m_nFinalPriceInCents: 300,
    m_nFinalPriceWithBundleDiscount: 100,
  });
  const g = build(
    main,
    [dlc, app(402, 'Other', 400, 4)],
    [{ id: 3, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: [group(2, 401, 403), group(4, 402)] } }],
  );
  const pack = g.offers.find((o) => o.id === 'sub/2');
  assert.equal(g.entitlements.find((d) => d.appId === 403).isUnlisted, true);
  assert.equal(
    pack.grants.some((x) => x.entitlementId === 'app/403'),
    true,
  );
  assert(!getGoalTargetIds(g, 'all_dlc', []).includes('app/403'));
  assert.equal(
    buildRecommendation(g, 'CN', ['app/400', ...pack.grants.map((x) => x.entitlementId)], ['app/402'], {}, 100000)
      .primary.totalMinor,
    100,
  );
});
test('identical catalog requests have stable charges even if target selection order changes', () => {
  const common = { region: 'CN', currency: 'CNY', kind: 'fixed', requires: ['b'] };
  const input = {
    catalogBase: 'b',
    owned: ['b'],
    region: 'CN',
    currency: 'CNY',
    offers: ['x', 'y', 'z'].map((id, i) => ({ ...common, id, items: [id], price: 10 + i })),
  };
  const a = solveDetailed({ ...input, target: ['z', 'x', 'y'] });
  const b = solveDetailed({ ...input, target: ['x', 'y', 'z'] });
  assert.deepEqual(a.ids, b.ids);
  assert.deepEqual(a.stepPrices, b.stepPrices);
});

test('large cart with a price-sensitive prepurchase keeps the order of all independent steps stable', () => {
  const common = { region: 'CN', currency: 'CNY', kind: 'fixed', requires: ['base'] };
  const tokens = Array.from({ length: 14 }, (_, i) => 'item' + i);
  const input = {
    catalogBase: 'base',
    owned: ['base'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      ...tokens.map((id, i) => ({ ...common, id, items: [id], price: 10 + i })),
      {
        ...common,
        id: 'bundle',
        kind: 'complete',
        items: ['item0', 'expansion'],
        price: null,
        completeItems: [
          { items: ['item0'], price: 80 },
          { items: ['expansion'], price: 30 },
        ],
      },
    ],
  };
  const a = solveDetailed({ ...input, target: [...tokens, 'expansion'] });
  const b = solveDetailed({ ...input, target: ['expansion', ...tokens.slice().reverse()] });
  assert.deepEqual(a.ids, b.ids);
  assert.deepEqual(a.stepPrices, b.stepPrices);
});
import * as selectionTools from '../dist-qa/solver/catalogSelection.js';
test('share only the exact same app across explicitly compatible works, never other titles or credits', () => {
  const game = {
    appId: 10,
    storeScope: { launcherId: 99 },
    entitlements: [
      { id: 'app/10', appId: 10, category: 'base' },
      { id: 'app/22', appId: 22, category: 'cosmetic', compatibleTitles: [10, 11] },
      { id: 'app/23', appId: 23, category: 'story', compatibleTitles: [10] },
      { id: 'app/24', appId: 24, category: 'gameplay', compatibleTitles: [10, 12] },
      { id: 'scope/10/edition/22', category: 'cosmetic', compatibleTitles: [10, 11] },
    ],
  };
  const records = { 11: { ownedIds: ['app/10', 'app/11', 'app/22', 'app/23', 'app/24', 'scope/10/edition/22'] } };
  assert.deepEqual([...selectionTools.sharedLicenses(game, records)], [['app/22', 11]]);
  assert.deepEqual([...selectionTools.sharedLicenses(game, { 11: { ownedIds: [] } })], []);
});
test('catalog checkout with two bases and shared packs matches 1200 independent small enumerations', () => {
  let seed = 833;
  const rand = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
  const tokens = ['a', 'b', 'a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
  for (let i = 0; i < 1200; i++) {
    const t = {
      owned: tokens.filter(() => !rand(5)),
      target: tokens.filter((k) => k.length === 1 || rand(2)),
      catalogBases: ['a', 'b'],
      offers: [],
      region: 'CN',
      currency: 'CNY',
    };
    const add = (items, kind, price, requires = []) =>
      t.offers.push({
        items,
        kind,
        price,
        requires,
        id: 'p' + t.offers.length,
        region: 'CN',
        currency: 'CNY',
        ...(kind === 'complete'
          ? { price: null, completeItems: items.map((x) => ({ items: [x], price: rand(15) + 1 })) }
          : {}),
      });
    for (const key of tokens) add([key], 'fixed', rand(10) + 1, key.length > 1 ? [key[0]] : []);
    for (const root of ['a', 'b']) {
      add([root, root + '1', root + '2'], rand(2) ? 'complete' : 'fixed', rand(20) + 1);
      add([root + '2', root + '3'], rand(2) ? 'together' : 'complete', rand(10) + 1, [root]);
    }
    add(['a1', 'b1'], 'complete', null, ['a', 'b']);
    const result = solveDetailed(t);
    assert.equal(result?.cost, enumerateAll(t), JSON.stringify({ t, result }));
    assert.equal(result.exhaustive, true);
  }
});
test('promoted unrelated games are not launcher choices even when the purchase note links to them', () => {
  const launcher = large.buildLauncher(
    {
      main: { ...parse(host), noteApps: [105] },
      region: 'CN',
      timestamp: 100000,
      listedIds: [],
      items: [],
      bundles: [],
    },
    [parse(app(101, 'A', 100)), parse(app(102, 'B', 100)), parse(app(105, 'Related promotion'))],
  );
  assert.deepEqual(
    launcher.storeScope.titles.map((t) => t.appId),
    [101, 102],
  );
});
test('paid starter chapter and upgrade SKU do not provide the full base via a shared AppID', () => {
  const game = build(
    {
      ...app(100, 'World'),
      purchase_options: [
        opt(301, 100, 'World Chapter 1'),
        opt(302, 250, 'World Upgrade Pack'),
        opt(303, 700, 'World'),
      ],
      included_items: { included_packages: [sub(301, 100), sub(302, 100), sub(303, 100)] },
    },
    [],
  );
  assert.equal(buildRecommendation(game, 'CN', [], ['app/100'], {}, 100000).primary.totalMinor, 700);
  assert.deepEqual(
    game.storeScope.otherOffers.map((o) => o.priceMinor),
    [100, 250],
  );
});
test('a season number inside a multi-item package does not grant unrelated items on its own', () => {
  const main = {
    ...app(410, 'Driving'),
    purchase_options: [opt(41, 500, 'Driving')],
    included_items: { included_packages: [sub(41, 410)] },
  };
  const a = {
    ...app(411, 'Driving Season 2', 410, 4),
    purchase_options: [opt(43, 500, 'Maps')],
    included_items: { included_packages: [sub(43, 411, 412)] },
  };
  const second = app(412, 'Track 3', 410, 4);
  const g = build(main, [a, second]);
  assert(!g.entitlements.find((e) => e.appId === 411).includes);
});
test('a returned subscription or temporary free promotion is not a permanent free license', () => {
  const trial = {
    ...app(204, 'World'),
    is_free: true,
    purchase_options: [{ ...opt(210, 0, 'World Free Weekend'), is_free_license: true }],
  };
  assert.equal(parse(trial).free, false);
  const subscription = {
    ...app(205, 'Club'),
    is_free: true,
    purchase_options: [{ ...opt(220, 0, 'Club'), free_with_master_sub_appid: 204 }],
  };
  assert.equal(parse(subscription).free, false);
});
test('only a verified pass can expand a package, a bonus mentioning the pass cannot', () => {
  const main = app(300, 'Planet');
  const subs = { included_packages: [sub(89, 301, 302, 303)] };
  const option = opt(89, 1000, 'Planet Season 2');
  const episode = (id, name, copy) => ({
    ...app(id, name, 300, 4),
    full_description_bbcode: copy,
    purchase_options: [option],
    included_items: subs,
  });
  const g = build(main, [
    episode(301, 'Planet Season 2', 'Planet Season 2 Expansion Pass includes an expansion, item and map.'),
    episode(302, 'Portrait', 'Receive by purchasing Planet Season 2 Expansion Pass'),
    episode(303, 'World', 'Extra map'),
  ]);
  assert.deepEqual(g.entitlements.find((e) => e.appId === 301).includes, ['app/302', 'app/303']);
  assert.equal(g.entitlements.find((e) => e.appId === 302).includes, undefined);
});
test('a separately released type 11 soundtrack has no base prerequisite, type 4 music still requires the game', () => {
  const main = {
    ...app(21, 'Base'),
    purchase_options: [opt(201, 2000, 'Base')],
    included_items: { included_packages: [sub(201, 21)] },
  };
  const item = (id, type) => ({
    ...app(id, 'Music', 21, type),
    purchase_options: [opt(300 + id, 800, 'Music')],
    included_items: { included_packages: [sub(300 + id, id)] },
  });
  const g = build(main, [item(22, 11), item(23, 4)]);
  const plan = (id) => buildRecommendation(g, 'CN', [], ['app/' + id], {}, 100000).primary;
  assert.equal(plan(22).totalMinor, 800);
  assert.equal(plan(23).totalMinor, 2800);
  assert.equal(plan(22).offers[0].offer.requires.length, 0);
});
test('manual complete prices expire with changed missing rights and cannot become a full price', () => {
  const base = {
    ...app(400, 'Main'),
    purchase_options: [
      opt(1, 100, 'Main'),
      { ...opt(2, 500, 'Collection'), packageid: undefined, bundleid: 12, must_purchase_as_set: false },
    ],
    included_items: {
      included_packages: [sub(1, 400)],
      included_bundles: [{ id: 12, success: 1, item_type: 2, included_appids: [400, 401] }],
    },
  };
  const group = (id, price) => ({
    m_nPackageID: id,
    m_rgIncludedAppIDs: [id],
    m_nBasePriceInCents: price,
    m_nFinalPriceInCents: price,
    m_nFinalPriceWithBundleDiscount: price,
  });
  const g = build(
    base,
    [app(401, 'Optional', 400, 4)],
    [{ id: 12, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: [group(400, 100), group(401, 400)] } }],
  );
  const value = (owned, missingIds) =>
    buildRecommendation(
      g,
      'CN',
      owned,
      ['app/400', 'app/401'],
      {
        'CN:bundle/12': {
          priceMinor: 210,
          region: 'CN',
          currency: 'CNY',
          updatedAt: g.catalogVerifiedAt,
          missingIds,
        },
      },
      100000,
    ).primary;
  assert.equal(value(['app/400'], ['app/401']).totalMinor, 210);
  assert.equal(value([], ['app/401']).totalMinor, 500);
  assert.equal(value([], undefined).totalMinor, 500);
  assert.equal(value([], ['app/400', 'app/401']).totalMinor, 210);
  assert.equal(value(['app/400'], ['app/400', 'app/401']).totalMinor, 400);
});
test('malformed bundle item keeps the public reference price and cannot enter a checkout', () => {
  const main = {
    ...app(400, 'Main'),
    purchase_options: [
      opt(1, 100, 'Main'),
      { ...opt(2, 50, 'Mystery'), packageid: undefined, bundleid: 12, must_purchase_as_set: false },
    ],
    included_items: {
      included_packages: [sub(1, 400)],
      included_bundles: [{ id: 12, success: 1, item_type: 2, included_appids: [400, 401] }],
    },
  };
  const g = build(
    main,
    [app(401, 'Bonus', 400, 4)],
    [{ id: 12, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: [null] } }],
  );
  const ref = g.offers.find((o) => o.id === 'bundle/12');
  assert.equal(ref.prices.CN.priceMinor, 50);
  assert.equal(ref.prices.CN.purchasable, false);
  assert.equal(buildRecommendation(g, 'CN', [], ['app/400'], {}, 100000).primary.totalMinor, 100);
});
import { buildShareUrl, parseShareParams } from '../dist-qa/lib/share.js';
test('shared title keeps launcher identity, explicit rewards, large selected sets, never exports ownership by default', () => {
  const rights = ['scope/50/edition/52', ...Array.from({ length: 90 }, (_, i) => 'app/' + (100 + i))];
  const url = new URL(
    buildShareUrl('https://steam.thewyj.uk', 50, 'CN', 'custom', {
      customTargetIds: rights,
      launcherId: 49,
      ownedIds: ['app/50'],
    }),
  );
  assert.equal(url.searchParams.get('launcher'), '49');
  assert(!url.searchParams.has('owned'));
  assert.deepEqual(parseShareParams(url.search).target, rights);
  assert.deepEqual(
    parseShareParams('?goal=custom&target=scope/50/edition/52,https://attacker.com,../../oops,app/4').target,
    ['scope/50/edition/52', 'app/4'],
  );
});
test('equipment and placeable buildings are usable even if included with paint or media', () => {
  for (const [name, description] of [
    ['Fans Fan Pack', '一系列新的卡车轮胎及配件，含配套涂装'],
    ['Deluxe Edition Upgrade Pack', 'Includes 5 In-game historical monuments, a soundtrack and more'],
  ]) {
    assert.equal(large.largeCategory({ type: 4, name, description }), 'gameplay');
  }
});
test('a zero-price bonus with no other SKU does not invalidate a paid completion', () => {
  const primary = {
    ...app(100, 'Simulator'),
    purchase_options: [
      opt(8, 200, 'Simulator'),
      { ...opt(9, 200, 'Collection'), packageid: undefined, bundleid: 55, must_purchase_as_set: false },
    ],
    included_items: {
      included_packages: [sub(8, 100)],
      included_bundles: [{ id: 55, success: 1, item_type: 2, included_appids: [100, 102] }],
    },
  };
  const dlc = {
    ...app(101, 'Map', 100, 4),
    purchase_options: [opt(7, 400, 'Map')],
    included_items: { included_packages: [sub(7, 101)] },
  };
  const bonus = app(102, 'Portrait', 100, 4);
  const group = (pid, key, price) => ({
    m_nPackageID: pid,
    m_rgIncludedAppIDs: [key],
    m_nBasePriceInCents: price,
    m_nFinalPriceInCents: price,
    m_nFinalPriceWithBundleDiscount: price,
  });
  const g = build(
    primary,
    [dlc, bonus],
    [{ id: 55, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: [group(8, 100, 200), group(44, 102, 0)] } }],
  );
  assert.equal(g.entitlements.find((e) => e.appId === 102).isFree, false);
  const plan = buildRecommendation(g, 'CN', ['app/100'], getGoalTargetIds(g, 'all_dlc', []), {}, 100000).primary;
  assert.equal(plan.totalMinor, 400);
  assert.deepEqual(plan.offerIds, ['sub/7']);
});
test('standalone free add-on and a free update included with the parent are distinct rights', () => {
  const main = {
    ...app(200, 'Universe'),
    purchase_options: [opt(1, 300, 'Universe')],
    included_items: { included_packages: [sub(1, 200)] },
  };
  const extra = (id, text, free) => ({
    ...app(id, 'Extra', 200, 4),
    purchase_notes: [{ type: 1, text_bbcode: text }],
    is_free: free,
    purchase_options: main.purchase_options,
    included_items: main.included_items,
  });
  const g = build(main, [
    extra(201, 'Chapter is a free update that is automatically included in Universe on Steam', true),
    extra(202, 'Episode is a free update that is automatically included in Universe on Steam', false),
    extra(203, 'This update is not automatically included in Universe on Steam', true),
  ]);
  assert.deepEqual(g.entitlements[0].includes, ['app/201', 'app/202']);
  assert(!g.offers.some((o) => o.id === 'app/free-201'));
  assert.equal(
    buildRecommendation(g, 'CN', ['app/200'], ['app/201', 'app/202'], {}, 100000).alreadySatisfied,
    true,
  );
  assert.deepEqual(buildRecommendation(g, 'CN', ['app/200'], ['app/203'], {}, 100000).primary.offerIds, [
    'app/free-203',
  ]);
});
test('an edition-specific play warning is not silently replaced by the base application relationship', () => {
  const main = {
    ...app(200, 'Universe'),
    purchase_options: [opt(1, 300, 'Universe')],
    included_items: { included_packages: [sub(1, 200)] },
  };
  const extra = {
    ...app(201, 'Character', 200, 4),
    full_description_bbcode: '要运行此 DLC，你需要拥有《Universe: Ultimate Edition》。',
    purchase_options: [opt(2, 500, 'Extra')],
    included_items: { included_packages: [sub(2, 201)] },
  };
  const g = build(main, [extra]);
  assert.equal(g.entitlements.find((e) => e.appId === 201).playability, 'unverified');
  assert(!getGoalTargetIds(g, 'playable', []).includes('app/201'));
  assert(getGoalTargetIds(g, 'all_dlc', []).includes('app/201'));
  assert.match(g.offers.find((o) => o.id === 'sub/2').purchaseNote, /Ultimate Edition/);
  assert.equal(g.offers.find((o) => o.id === 'sub/2').prices.CN.priceMinor, 500);
});
test('official add-on edition is selectable but does not grant its required base', () => {
  const master = {
    ...app(100, 'Game'),
    purchase_options: [
      {
        ...opt(5, 200, 'Add-on collection'),
        packageid: undefined,
        bundleid: 33,
        is_edition: true,
        must_purchase_as_set: false,
      },
    ],
    included_items: { included_bundles: [{ id: 33, success: 1, item_type: 2, included_appids: [102, 103] }] },
  };
  const lines = [102, 103].map((id) => ({
    m_nPackageID: id,
    m_rgIncludedAppIDs: [id],
    m_nBasePriceInCents: 100,
    m_nFinalPriceInCents: 100,
    m_nFinalPriceWithBundleDiscount: 100,
  }));
  const g = build(
    master,
    [app(102, 'Character A', 100, 4), app(103, 'Character B', 100, 4)],
    [{ id: 33, bundleData: { m_bMustPurchaseAsSet: false, m_rgItems: lines } }],
  );
  const offer = g.offers.find((o) => o.id === 'bundle/33');
  assert.equal(offer.isEditionPreset, true);
  assert.deepEqual(offer.requires, ['app/100']);
  assert.deepEqual(
    offer.grants.map((x) => x.entitlementId),
    ['app/102', 'app/103'],
  );
});
test('mixed cosmetic packs are distinct from currency and permanent outfits', () => {
  const c = (description) => large.largeCategory({ type: 4, name: 'Team gift', description });
  assert.equal(c('特遣队员外观、双倍经验等级代币（1小时）'), 'cosmetic_bundle');
  assert.equal(c('特遣队员外观、双倍经验等级代币、1100点使命召唤点数'), 'consumable');
  assert.equal(c('特遣队员外观、贴纸'), 'cosmetic');
});

import { editionStatements } from '../dist-qa/data/editionEvidence.js';
test('an alternate regional SKU must confer the same verified rights but cannot reuse the first region price', () => {
  const statement = {
    baseId: 407,
    editionId: 500,
    standardId: 499,
    upgradeId: 501,
    markets: ['CN', 'JP'],
    regionalSkus: { JP: { standardId: 599, editionId: 600 } },
    extras: 'Pack',
    source: 'https://store.steampowered.com/app/407/?cc=cn',
    checked: '2026-02-10T00:00:00Z',
  };
  editionStatements.push(statement);
  try {
    const sale = (packageid, name, amount) => ({
      packageid,
      purchase_option_name: name,
      final_price_in_cents: String(amount),
      formatted_final_price: '¥' + (amount / 100).toLocaleString('en-US'),
    });
    const raw = {
      ...app(407, 'Track'),
      purchase_options: [
        sale(599, 'Track', 200000),
        sale(600, 'Silver', 300000),
        sale(501, 'Silver Upgrade', 140000),
      ],
      included_items: { included_packages: [sub(599, 407), sub(600, 407), sub(501)] },
    };
    const buildMarket = (record) =>
      large.buildStoreGame({
        main: large.listedApp(record, 407, 'JP'),
        region: 'JP',
        items: [],
        listedIds: [],
        bundles: [],
        timestamp: 100000,
      });
    const g = buildMarket(raw),
      full = g.offers.find((o) => o.id === 'sub/600');
    assert.equal(full.editionTier, 'deluxe');
    assert.equal(full.prices.CN, undefined);
    assert.deepEqual(
      full.grants.map((x) => x.entitlementId),
      ['app/407', 'scope/407/edition/500'],
    );
    assert.equal(new URL(full.grants[1].evidence.sourceUrl).searchParams.get('cc'), 'jp');
    const target = full.grants.map((x) => x.entitlementId);
    const upgrade = buildRecommendation(g, 'JP', ['app/407'], target, {}, 100000).primary;
    assert.equal(upgrade.totalMinor, 140000);
    assert.deepEqual(upgrade.offerIds, ['sub/501']);
    const wrong = buildMarket({
      ...raw,
      purchase_options: [
        sale(499, 'Track', 200000),
        sale(500, 'Silver', 300000),
        sale(501, 'Silver Upgrade', 140000),
      ],
      included_items: { included_packages: [sub(499, 407), sub(500, 407), sub(501)] },
    });
    assert(!wrong.offers.some((o) => o.id === 'sub/501'), 'wrong-market SKU pair must not authorize an upgrade');
  } finally {
    editionStatements.pop();
  }
});
test('changing market may highlight an equivalent version only if all saved rights still match', () => {
  const grants = (ids) => ids.map((entitlementId) => ({ entitlementId }));
  const offers = [
    { id: 'sub/110', editionTier: 'base', grants: grants(['base']) },
    { id: 'sub/111', editionTier: 'deluxe', grants: grants(['base', 'bonus']) },
  ];
  const state = {
    presetEditionId: 'sub/21',
    packSelections: { 'sub/21': ['base', 'bonus'] },
    ownedIds: ['base', 'bonus'],
  };
  assert.equal(selectionTools.selectedEdition(offers, state, state.ownedIds)?.id, 'sub/111');
  assert.equal(selectionTools.selectedEdition(offers, state, ['base'])?.id, 'sub/110');
  assert.equal(
    selectionTools.selectedEdition(
      offers,
      { ...state, packSelections: { 'sub/21': ['base', 'other'] } },
      state.ownedIds,
    )?.id,
    'sub/110',
  );
});
