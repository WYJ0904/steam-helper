import assert from 'node:assert/strict';
import fs from 'node:fs';
import { roots, read, loadResponse, evidenceDir as dir } from './large-store-cases.mjs';
const output = process.env.AUDIT_RESULT_DIR ?? dir;
fs.mkdirSync(output, { recursive: true });
const files = fs.readdirSync(dir);
const sets = (prefix) =>
  files.filter((f) => f.startsWith(prefix) && f.endsWith('.json')).map((f) => read(f.slice(0, -5)));
const list = (prefix) => sets(prefix).flatMap((x) => x.response.store_items);
const subRows = [...list('sub-list-'), ...list('extra-sub-list-')];
const subs = new Map(subRows.map((x) => [x.id, x]));
const bundleLines = new Map([...subRows, ...read('bundle-members').response.store_items].map((x) => [x.id, x]));
const references = Object.assign({}, ...sets('ref-'), ...sets('extra-ref-'));
const terms = read('characters-en').response.store_items;
const apps = new Map(
  [...list('base-'), ...list('kids-'), ...list('title-'), ...list('linked-'), ...list('own-')].map((x) => [
    x.id,
    x,
  ]),
);
const seasonInfo = read('html-sub-1369849');
const ids = (a) => [...new Set(a)].sort((a, b) => a - b);
const num = (k) => Number(k.split('/')[1]);
const dollars = (c) => (c / 100).toFixed(2);
const verified = new Map(),
  allLinks = new Set(),
  groupIds = new Set(),
  freeIds = new Set(),
  summaries = [],
  audit = [],
  dlcLog = [];
function validLink(url, kind, key) {
  const u = new URL(url);
  assert.equal(u.origin, 'https://store.steampowered.com');
  assert.equal(u.pathname, '/' + kind + '/' + key + '/');
  assert.equal(u.searchParams.get('cc')?.toUpperCase(), 'CN');
  allLinks.add(u.href);
}
function qualify(app, parent) {
  if (
    !app ||
    !app.visible ||
    app.success !== 1 ||
    app.type !== 4 ||
    app.related_items?.parent_appid !== parent ||
    app.release?.is_coming_soon
  )
    return false;
  if (app.purchase_options?.length && app.purchase_options.every((p) => p.recurrence_info)) return false;
  const copy = app.name + ' ' + (app.full_description_bbcode ?? '');
  if (/(?:[\d,]+\s*(?:点使命召唤|点数|模拉币|COD Points|CP\b)|\btrial\b|公测|试玩)/i.test(copy)) return false;
  return true;
}

for (const rootId of roots) {
  const root = loadResponse(rootId);
  const top = read('app-' + rootId + '-schinese')[rootId].data;
  assert.equal(top.steam_appid, rootId);
  assert(root?.storeScope, 'missing structured catalog ' + rootId);
  const scope = root.storeScope;
  const listed = ids(top.dlc);
  assert.deepEqual(ids(scope.listedIds), listed, 'DLC identity drift ' + rootId);
  const expected = listed.filter((n) => qualify(apps.get(n), rootId));
  assert.deepEqual(ids(scope.verifiedIds), expected, 'strict membership ' + rootId);
  assert(expected.length >= 15);
  assert.equal(scope.verifiedIds.length, expected.length);
  for (const i of listed) {
    const row = apps.get(i);
    assert(row && row.visible && row.related_items?.parent_appid === rootId);
    const included = expected.includes(i);
    dlcLog.push([
      rootId,
      i,
      row.name,
      included ? '计入' : '排除',
      scope.excluded.find((e) => e.appId === i)?.reason ?? '',
      'https://store.steampowered.com/app/' + i + '/?cc=cn',
    ]);
  }
  const products = new Set(),
    payment = new Set(),
    complete = new Set(),
    fixed = new Set(),
    together = new Set(),
    purchaseOptions = new Set();
  const titles = scope.titles ?? [root];
  if (scope.titles) {
    assert.deepEqual(ids(titles.map((t) => t.appId)), [1962663, 3595230, 3595270, 3606480, 4384550, 4435490]);
    assert.equal(root.offers.length, 0);
    assert.equal(root.entitlements.length, 0);
    assert(read('app-1938090-schinese')[1938090].data.detailed_description.includes('战争地带'));
    for (const x of listed)
      assert(
        titles.some((t) => t.storeScope.listedIds.includes(x)),
        'not reachable on a compatible work ' + x,
      );
  }
  for (const game of titles) {
    const id = game.appId;

    const parent = apps.get(id);
    assert.equal(parent.type, 0);
    assert(!game.storeScope.retryAt, 'incomplete upstream ' + id);
    const now = Date.parse(game.catalogVerifiedAt);
    validLink(game.storeUrl, 'app', id);
    if (scope.titles) {
      assert.equal(game.storeScope.requiresLauncher, parent.related_items?.parent_appid === rootId);
      for (const d of game.storeScope.listedIds) {
        const rel = apps.get(d).related_items;
        assert(
          rel.parent_appid === id || (rel.parent_appid === rootId && rel.dlc_parent_appids?.includes(id)),
          'wrong work ' + d + ' on ' + id,
        );
      }
      const expectedModes = {
        4435490: ['战役', '多人模式', '无人区'],
        3606480: ['战役', '多人模式', '丧尸模式'],
        4384550: ['战役', '多人模式', '丧尸模式'],
        3595230: ['战役', '多人模式'],
        3595270: ['战役', '多人模式', '丧尸模式'],
        1962663: ['生存竞技'],
      }[id];
      assert.deepEqual(game.storeScope.modes.slice().sort(), expectedModes.sort());
      for (const g of titles)
        if (g !== game)
          assert(!game.entitlements.some((e) => e.appId === g.appId && !e.isCrossGame), 'other title counted');
    }
    const relatedIds = files
      .filter((f) => f.startsWith('linked-' + rootId + '-'))
      .flatMap((f) => read(f.slice(0, -5)).response.store_items.map((x) => x.id));
    if (scope.titles) {
      const shared = [...listed, ...relatedIds].filter((n) =>
        apps.get(n)?.related_items?.dlc_parent_appids?.includes(id),
      );
      const native = read('app-' + id + '-schinese')[id].data.dlc ?? [];
      assert.deepEqual(ids(game.storeScope.listedIds), ids([...shared, ...native]), 'work coverage ' + id);
    } else assert.deepEqual(ids(game.storeScope.linkedIds ?? []), ids(relatedIds), 'extra DLC discovery ' + id);
    for (const o of parent.purchase_options ?? []) {
      if (o.is_edition === true) {
        const id = o.bundleid ? 'bundle/' + o.bundleid : 'sub/' + o.packageid;
        assert(
          game.offers.some((item) => item.id === id && item.isEditionPreset),
          'official edition missing ' + id,
        );
      }
    }
    const skus = new Set([...game.offers, ...game.storeScope.otherOffers].map((o) => o.id));
    const related = [
      parent,
      ...game.storeScope.listedIds.map((k) => apps.get(k)),
      ...(game.storeScope.linkedIds ?? []).map((k) => apps.get(k)),
    ];
    for (const d of related) {
      assert(d?.success === 1 && d.visible);
      const e = game.entitlements.find((e) => e.appId === d.id);
      assert(e && !e.isCrossGame, 'missing child ' + d.id + ' on ' + id);
      if (d.type === 4) assert.equal(e.parentAppId, id);
      for (const p of d.purchase_options ?? []) {
        if (p.is_free_license || p.user_can_purchase === false) continue;
        const key = p.bundleid ? 'bundle/' + p.bundleid : 'sub/' + p.packageid;
        assert(skus.has(key), 'omitted offer ' + key + ' for ' + d.id);
        purchaseOptions.add(key);
      }
      if (
        rootId === 1938090 &&
        expected.includes(d.id) &&
        /双倍.{0,6}代币|泡泡糖/.test(d.full_description_bbcode)
      ) {
        assert.equal(e.category, 'cosmetic_bundle', 'mixed content ' + d.id);
      }
      if (d.id === 758420) {
        assert(read('app-758420-schinese')[758420].data.detailed_description.includes('Ultimate Edition'));
        assert.equal(Number(read('app-758420-english')[758420].data.fullgame.appid), 218620);
        assert.equal(e.playability, 'unverified');
      }
      if (
        (d.purchase_notes ?? []).some((n) =>
          n.text_bbcode?.includes('is a free update that is automatically included in'),
        )
      ) {
        assert.equal(e.includedInBase, true);
        assert(game.entitlements.find((x) => x.id === game.baseEntitlementId).includes.includes(e.id));
        assert(!skus.has('app/free-' + d.id), 'automatic update cannot require another step');
      } else if (d.is_free && !d.best_purchase_option && !d.release?.is_coming_soon && !/公测|试玩/.test(d.name)) {
        assert(skus.has('app/free-' + d.id), 'free claim unavailable ' + d.id);
      }
      if ([4241400, 4232880].includes(d.id)) {
        assert.equal(e.category, 'season_pass');
        const sub = subs.get(d.id === 4241400 ? 1484711 : 1481859);
        assert.deepEqual(
          ids(e.includes.map(num)),
          ids(sub.included_appids.filter((x) => x !== d.id)),
          'confirmed pass ' + d.id,
        );
      }
      if ([4241410, 4232890].includes(d.id)) assert(!e.includes, 'bonus cannot confer entire pass');
      if (e.hasDistinctLicense) {
        const source = terms.find((x) => x.id === e.appId)?.full_description_bbcode;
        assert(source);
        for (const name of e.includes.map((k) => game.entitlements.find((e) => e.id === k).nameZh))
          assert(source.includes(name), 'roster ' + name);
      }
    }
    for (const o of [...game.offers, ...game.storeScope.otherOffers]) {
      const [kind, number] = o.id.split('/');
      const key = Number(number.replace('free-', ''));
      const s = o.prices?.CN;
      const val = s ? s.priceMinor : o.priceMinor;
      const url = o.storeUrl ?? o.url;
      validLink(url, kind, key);
      if (s) {
        assert.equal(s.currency, 'CNY');
        assert.equal(s.region, 'CN');
        assert(s.purchasable && s.priceMinor !== null);
        assert(Date.parse(s.validUntil) > now && (!s.promoEndsAt || Date.parse(s.promoEndsAt) > now));
        assert(!o.contentsIncomplete);
        const grants = o.grants.map((g) => g.entitlementId);
        assert.equal(grants.length, new Set(grants).size);
        if (!grants.includes(game.baseEntitlementId)) {
          // Steamworks soundtrack apps (type 11) can be bought without owning the game.
          const onlySoundtracks = grants.every((k) => k.startsWith('app/') && apps.get(num(k))?.type === 11);
          if (onlySoundtracks) assert.deepEqual(o.requires, [], 'no parent purchase needed for ' + o.id);
          else assert(o.requires.includes(game.baseEntitlementId), 'no base prerequisite ' + o.id);
        }
        for (const k of grants) {
          const e = game.entitlements.find((t) => t.id === k);
          assert(e);
          if (e.isCrossGame && e.parentAppId && !grants.includes('app/' + e.parentAppId))
            assert(o.requires.includes('app/' + e.parentAppId), 'missing other parent ' + o.id);
        }
      }
      let basis = '',
        rawIds = [],
        modifier = '';
      if (kind === 'sub') {
        const sub = subs.get(key);
        assert(sub?.success === 1 && sub.visible && sub.item_type === 1, 'missing package ' + key);
        const q = sub.purchase_options?.find((p) => p.packageid === key);
        assert(q);
        if (q.free_with_master_sub_appid) {
          assert.equal(o.group, 'subscription');
          assert.equal(val, null);
          modifier = '仅会员';
        } else {
          assert.equal(val, Number(q.final_price_in_cents), 'package price ' + key);
          assert.match(q.formatted_final_price, /^¥[\d,]+\.\d{2}$/);
          assert.equal(Number(q.formatted_final_price.replace(/\D/g, '')), val);
        }
        if (q.recurrence_info) assert.equal(o.group, 'subscription');
        rawIds = sub.included_appids?.slice() ?? [];
        basis = 'Steam GetItems packageid';
        if (s) {
          const rights = o.grants.map((x) => x.entitlementId);
          if (key === 1100714) {
            const copy = read('app-381210-english')[381210].data.detailed_description;
            for (const id of [2526530, 2526540, 2526550]) {
              assert(copy.includes(apps.get(id).name.split(' - ').pop().replace(' Pack', '')));
              rawIds.push(id);
            }
            modifier = '黄金版的三个组合包见 Steam 英文版本说明';
          }
          if (key === 1369849) {
            assert(seasonInfo.includes('3777640') && seasonInfo.includes('Season 20'));
            rawIds.push(3777640);
            modifier = '未公开的随包项，仅按同一程序包核对';
          }
          assert.deepEqual(
            ids(rights.filter((k) => k.startsWith('app/')).map(num)),
            ids(rawIds),
            'rights ' + o.id,
          );
          if (key === 1641553 || key === 1743485) {
            assert(rights.includes('scope/4435490/edition/1641553'));
            assert(read('html-sub-' + key).includes('Vault Edition'));
            if (key === 1743485) assert.deepEqual(o.requires, ['app/4435490']);
            else assert.equal(o.blockedBy, 'app/4435490');
            modifier = '金库版说明及同平台升级条件单独核实';
          }
        }
        fixed.add(o.id);
      } else if (kind === 'bundle') {
        const html = read('bundle-' + key);
        const raw = html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
        assert(raw && html.includes('data-ds-bundleid="' + key + '"'));
        const data = JSON.parse(raw.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
        assert.equal(
          val,
          data.m_rgItems.reduce((n, x) => n + x.m_nFinalPriceWithBundleDiscount, 0),
          'bundle total ' + key,
        );
        assert.equal(!!data.m_bMustPurchaseAsSet, o.offerKind === 'together');
        if (o.offerKind === 'together') together.add(o.id);
        else complete.add(o.id);
        for (const part of data.m_rgItems) {
          const pkg = bundleLines.get(part.m_nPackageID);
          assert(pkg?.success === 1, 'no independent line ' + part.m_nPackageID);
          const members = pkg.included_appids?.slice() ?? [];
          if (pkg.id === 1369849 && seasonInfo.includes('3777640')) members.push(3777640);
          assert.deepEqual(ids(part.m_rgIncludedAppIDs), ids(members), 'nested package ' + pkg.id);
          if (o.offerKind === 'complete') {
            const match = s.completeItems.find((x) => x.packageId === pkg.id);
            assert(match);
            assert.equal(match.priceMinor, part.m_nFinalPriceWithBundleDiscount);
            assert.deepEqual(ids(match.entitlementIds.map(num)), ids(members));
          }
          rawIds.push(...members);
          groupIds.add(key + '/' + part.m_nPackageID);
        }
        assert.deepEqual(ids(o.grants.map((g) => num(g.entitlementId))), ids(rawIds), 'bundle membership ' + key);
        basis = 'Steam bundle HTML + packageid';
      } else {
        assert.equal(val, 0);
        assert(apps.get(key).is_free === true && !apps.get(key).best_purchase_option);
        assert.equal(apps.get(key).free_weekend, undefined);
        assert.deepEqual(
          o.grants.map((g) => g.entitlementId),
          ['app/' + key],
        );
        freeIds.add(key);
        rawIds = [key];
        basis = 'Steam free license';
      }
      if (verified.has(o.id)) assert.equal(verified.get(o.id), val, 'price varies across games');
      verified.set(o.id, val);
      products.add(o.id);
      if (val > 0) payment.add(o.id);
      audit.push([
        rootId,
        id,
        o.id,
        o.nameZh ?? o.name,
        o.offerKind ?? o.group,
        val === null ? '会员另计' : dollars(val),
        basis,
        ids(rawIds).join('|'),
        o.requires?.join('|') ?? '',
        modifier,
        url,
      ]);
    }
  }
  summaries.push({
    id: rootId,
    official: top.dlc.length,
    listed: listed.length,
    strict: expected.length,
    linked: scope.linkedIds?.length ?? 0,
    products: products.size,
    positive: payment.size,
    sub: fixed.size,
    complete: complete.size,
    together: together.size,
  });
}
let refsMatched = 0;
const exceptions = [];
for (const [id, r] of Object.entries(references)) {
  const ref = r.data?.price_overview;
  if (!ref) continue;
  assert.equal(ref.currency, 'CNY');
  const app = apps.get(Number(id));
  const quotes = app?.purchase_options ?? [];
  const p = quotes.find((p) => Number(p.final_price_in_cents) === ref.final);
  if (p) {
    const key = p.packageid ? 'sub/' + p.packageid : 'bundle/' + p.bundleid;
    assert.equal(verified.get(key), ref.final, 'appdetails matched SKU ' + key);
    refsMatched++;
  } else exceptions.push({ id, app: app?.name, amount: ref.final });
}
const csv = (file, rows) =>
  fs.writeFileSync(
    output + '/' + file + '.csv',
    '\ufeff' +
      rows.map((row) => row.map((x) => '"' + String(x).replaceAll('"', '""') + '"').join(',')).join('\r\n') +
      '\r\n',
  );
csv('offers', [
  [
    '主游戏',
    '作品',
    '商品',
    '名称',
    '交易类型',
    '国区公开价（元）',
    '依据',
    '所含 AppID',
    '前置',
    '说明',
    '购买入口',
  ],
  ...audit,
]);
csv('dlc', [['主游戏', 'AppID', '名称', '严格门槛', '排除原因', '来源'], ...dlcLog]);
const totals = {
  unique: verified.size,
  charged: [...verified.values()].filter((v) => v > 0).length,
  sub: [...verified.keys()].filter((x) => x.startsWith('sub/')).length,
  bundles: [...verified.keys()].filter((x) => x.startsWith('bundle/')).length,
  free: freeIds.size,
  uniqueStoreLinks: allLinks.size,
  linkChecks: audit.length,
  lines: groupIds.size,
  refsMatched,
  exceptions,
};
console.table(summaries);
console.log(totals);
fs.writeFileSync(output + '/products.json', JSON.stringify({ totals, summaries }, null, 2));
assert.equal(exceptions.length, 0);
