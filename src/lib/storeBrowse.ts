import type { StoreRegion, GameRecord, CompleteBundleItemPrice } from '../types/catalog.js';
import { MULTI_REGION_META } from './regions.js';
import {
  classifyEditionTier,
  type ExtractedBundleInfo,
  type CatalogItemMeta,
  type ExtractedPackageInfo,
  type ExtractedDlcInfo,
} from './steamParser.js';

type Row = Record<string, unknown>;
const object = (x: unknown): x is Row => x !== null && typeof x === 'object' && !Array.isArray(x);
const rows = (x: unknown): Row[] => (Array.isArray(x) ? x.filter(object) : []);
const id = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;
function cents(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,12}$/.test(value)) return null;
  return Number(value);
}

// Country is fixed by the caller. Also check the independently formatted amount,
// including the decimal distinction between yen and yuan. No symbol-only conversion.
export function readOptionPrice(option: Row, region: StoreRegion) {
  const price = cents(option.final_price_in_cents);
  const label = option.formatted_final_price;
  if (!price || typeof label !== 'string') return null;
  const patterns: Record<StoreRegion, RegExp> = {
    CN: /^¥[\d,]+\.\d\d$/,
    US: /^\$[\d,]+\.\d\d$/,
    JP: /^¥[\d,]+$/,
    HK: /^HK\$[\d,]+\.\d\d$/,
    TW: /^NT\$[\d,]+(?:\.00)?$/,
    GB: /^£[\d,]+\.\d\d$/,
    EU: /^[\d.]+,\d\d€$/,
  };
  const formatted = label.replace(/\s/g, '');
  if (!patterns[region].test(formatted)) return null;
  const amount =
    Number(formatted.replace(/\D/g, '')) *
    (region === 'JP' || (region === 'TW' && !formatted.includes('.')) ? 100 : 1);
  return amount === price ? price : null;
}

export interface BrowseBundle {
  id: number;
  together: boolean;
  appIds: number[];
  priceMinor: number | null;
  promoEndsAt?: string;
}

export function parseBrowseItem(item: unknown, appid: number, region: StoreRegion) {
  if (
    !object(item) ||
    item.item_type !== 0 ||
    item.id !== appid ||
    item.appid !== appid ||
    item.success !== 1 ||
    item.visible !== true ||
    item.type !== 0 ||
    typeof item.name !== 'string' ||
    !item.name.trim()
  )
    return null;
  const parts = object(item.included_items) ? item.included_items : {};
  const members: Record<number, CatalogItemMeta> = {};
  const children: ExtractedDlcInfo[] = [];
  const includedPackages = rows(parts.included_packages);
  const applications = rows(parts.included_apps);
  const packages: ExtractedPackageInfo[] = [];
  const bundles: BrowseBundle[] = [];
  const excluded = new Set<number>();
  const meta = MULTI_REGION_META[region];
  for (const child of applications) {
    if (
      child.item_type !== 0 ||
      !id(child.id) ||
      child.id !== child.appid ||
      child.success !== 1 ||
      typeof child.name !== 'string' ||
      child.id === appid
    )
      continue;
    const parent = object(child.related_items) ? child.related_items.parent_appid : undefined;
    const parentAppId = id(parent) ? parent : undefined;
    const appType = child.type === 4 ? 'dlc' : child.type === 0 ? 'game' : 'other';
    members[child.id] = { name: child.name, appType, parentAppId };
    if (parentAppId !== appid || appType !== 'dlc') continue;
    // A best option can be a deluxe package containing the base game. Only a
    // verified singleton package can be used as a direct DLC quote here.
    const best = object(child.best_purchase_option) ? child.best_purchase_option : null;
    const sub =
      best && includedPackages.find((p) => p.id === best.packageid && p.item_type === 1 && p.success === 1);
    const single =
      !!sub &&
      Array.isArray(sub.included_appids) &&
      sub.included_appids.length === 1 &&
      sub.included_appids[0] === child.id;
    const price =
      best && single && !best.recurrence_info && !best.is_free_license ? readOptionPrice(best, region) : null;
    children.push({
      appid: child.id,
      name: child.name,
      appType,
      fullgameAppId: parentAppId,
      comingSoon: object(child.release) && child.release.is_coming_soon === true,
      isFree:
        child.is_free === true &&
        !(object(child.release) && child.release.is_coming_soon === true) &&
        !best?.free_with_master_sub_appid &&
        !best?.recurrence_info &&
        !price,
      priceMinor: price,
      initialPriceMinor: price && best ? cents(best.original_price_in_cents) : null,
      discountPercent: price && best && typeof best.discount_pct === 'number' ? best.discount_pct : 0,
      currency: price ? meta.currency : null,
      packages: price && id(best?.packageid) ? [best.packageid] : [],
      referenceOnly: !price,
    });
  }
  let partialFree = classifyEditionTier(item.name) === 'partial';
  const seen = new Set<string>();
  for (const option of rows(item.purchase_options)) {
    const isBundle = id(option.bundleid);
    const key = isBundle ? option.bundleid : option.packageid;
    if (!id(key) || typeof option.purchase_option_name !== 'string') continue;
    const name = option.purchase_option_name.trim();
    const kind = classifyEditionTier(name);
    if (kind === 'partial' && option.is_free_license === true) partialFree = true;
    if (
      option.recurrence_info ||
      (option.free_with_master_sub_appid && !cents(option.final_price_in_cents)) ||
      option.user_can_purchase === false ||
      kind === 'demo'
    ) {
      if (!isBundle) excluded.add(key);
      continue;
    }
    const label = (isBundle ? 'bundle/' : 'sub/') + key;
    if (seen.has(label)) continue;
    seen.add(label);
    const source = (isBundle ? rows(parts.included_bundles) : includedPackages).find(
      (p) => p.item_type === (isBundle ? 2 : 1) && p.id === key && p.success === 1,
    );
    const ids = source?.included_appids;
    const appIds = Array.isArray(ids) && ids.every(id) ? [...new Set<number>(ids)] : [];
    const ends = rows(option.active_discounts)
      .map((d) => d.discount_end_date)
      .filter(id);
    const promoEndsAt = ends.length ? new Date(Math.min(...ends) * 1000).toISOString() : undefined;
    const priceMinor = readOptionPrice(option, region);
    if (isBundle) {
      if (typeof option.must_purchase_as_set === 'boolean')
        bundles.push({ id: key, together: option.must_purchase_as_set, appIds, priceMinor, promoEndsAt });
    } else {
      packages.push({
        id: key,
        name,
        currency: priceMinor ? meta.currency : null,
        priceMinor,
        promoEndsAt,
        sourceUrl: 'https://store.steampowered.com/app/' + appid + '/?cc=' + meta.cc,
        initialPriceMinor: cents(option.original_price_in_cents),
        discountPercent: typeof option.discount_pct === 'number' ? option.discount_pct : 0,
        apps: appIds.map((i) => ({
          id: i,
          name: i === appid ? String(item.name) : (members[i]?.name ?? 'Steam 商品 ' + i),
        })),
      });
    }
  }
  const released = !(object(item.release) && item.release.is_coming_soon === true);
  const freeBase =
    released &&
    item.is_free === true &&
    !partialFree &&
    !item.free_weekend &&
    !item.free_weekend_end &&
    !item.best_purchase_option &&
    classifyEditionTier(item.name) !== 'demo';
  // A launcher is confirmed by listed packages for *different* games with an explicit
  // common parent. Cross-promotion, title words and collections cannot establish it.
  const sold = new Set(packages.flatMap((p) => p.apps.map((a) => a.id)));
  const childGames = Object.entries(members)
    .filter(([key, m]) => m.appType === 'game' && m.parentAppId === appid && sold.has(Number(key)))
    .map(([key]) => Number(key));
  const launcherIds = !sold.has(appid) && childGames.length >= 2 ? childGames : [];
  const parent = object(item.related_items) ? item.related_items.parent_appid : undefined;
  return {
    name: item.name,
    members,
    children,
    packages,
    bundles,
    excluded,
    freeBase,
    partialFree,
    launcherIds,
    parent: id(parent) ? parent : undefined,
    raw: item,
  };
}

export function browseUrl(appId: number, region: StoreRegion) {
  const url = new URL('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/');
  url.searchParams.set(
    'input_json',
    JSON.stringify({
      ids: [{ appid: appId }],
      context: { country_code: MULTI_REGION_META[region].cc.toUpperCase(), language: 'schinese' },
      data_request: {
        include_all_purchase_options: true,
        include_basic_info: true,
        include_related_items: true,
        include_release: true,
        include_included_items: true,
      },
    }),
  );
  return url;
}

/** HTML carries package-level prices and can include unlisted IDs absent from
 * the public membership list. Preserve those IDs for ownership, with a warning. */
export function checkBundleEvidence(
  html: ExtractedBundleInfo,
  option: BrowseBundle | undefined,
  region: StoreRegion,
) {
  const data = html.bundleData;
  const ids = new Set(data?.m_rgItems?.flatMap((x) => x.m_rgIncludedAppIDs ?? []));
  const invalid = { bundle: null, gap: '捆绑包的价格、区服或购买规则不一致，已排除' };
  const currency = MULTI_REGION_META[region].currency;
  if (html.officialCurrency && html.officialCurrency !== currency) return invalid;
  if (!option) {
    if (!html.officialCurrency || !html.officialPriceMinor) return invalid;
    return { bundle: html, gap: undefined };
  }
  if (
    option.id !== html.id ||
    Boolean(data?.m_bMustPurchaseAsSet) !== option.together ||
    option.appIds.some((id) => !ids.has(id)) ||
    !option.priceMinor ||
    (html.officialPriceMinor && html.officialPriceMinor !== option.priceMinor)
  )
    return invalid;
  return {
    bundle: {
      ...html,
      officialPriceMinor: option.priceMinor,
      officialCurrency: currency,
      promoEndsAt: option.promoEndsAt,
    },
    gap: ids.size !== option.appIds.length ? '部分随包内容仅在捆绑包页面列出，请核对账号权益' : undefined,
  };
}

// Accept the direct DLC or an explicitly listed package of verified same-parent DLC.
// A cheaper base edition is a different offer.
export function matchDlcPackage(dlc: ExtractedDlcInfo, raw: unknown, region: StoreRegion): ExtractedDlcInfo {
  const candidates = rows(raw).filter(
    (p) =>
      p.item_type === 1 &&
      p.success === 1 &&
      p.visible === true &&
      id(p.id) &&
      dlc.listedPackages?.includes(p.id) &&
      Array.isArray(p.included_appids) &&
      p.included_appids.includes(dlc.appid),
  );
  let best: ExtractedDlcInfo | undefined;
  const options = candidates.flatMap((p) => rows(p.purchase_options).filter((o) => o.packageid === p.id));
  if (options.length && options.every((o) => o.recurrence_info)) {
    return { ...dlc, subscriptionOnly: true, referenceOnly: true, priceMinor: null, isFree: false };
  }
  for (const p of candidates) {
    const otherIds = [...new Set((p.included_appids as unknown[]).filter((x) => x !== dlc.appid))];
    const children = object(p.included_items) ? rows(p.included_items.included_apps) : [];
    const packageMembers: NonNullable<ExtractedDlcInfo['packageMembers']> = [];
    for (const other of otherIds) {
      const child = children.find(
        (c) => c.id === other && c.appid === other && c.item_type === 0 && c.success === 1 && c.type === 4,
      );
      if (
        !id(other) ||
        !child ||
        typeof child.name !== 'string' ||
        !object(child.related_items) ||
        !id(dlc.fullgameAppId) ||
        child.related_items.parent_appid !== dlc.fullgameAppId
      )
        break;
      packageMembers.push({ appid: other, name: child.name, parentAppId: dlc.fullgameAppId });
    }
    if (packageMembers.length !== otherIds.length) continue;
    for (const option of rows(p.purchase_options)) {
      if (
        !id(option.packageid) ||
        option.packageid !== p.id ||
        option.recurrence_info ||
        option.is_free_license ||
        option.user_can_purchase === false ||
        typeof option.purchase_option_name !== 'string' ||
        ['demo', 'upgrade'].includes(classifyEditionTier(option.purchase_option_name))
      )
        continue;
      const priceMinor = readOptionPrice(option, region);
      if (!priceMinor || (best?.priceMinor && priceMinor >= best.priceMinor)) continue;
      const ends = rows(option.active_discounts)
        .map((d) => d.discount_end_date)
        .filter(id);
      best = {
        ...dlc,
        packages: [option.packageid],
        packageMembers,
        packageTitle: packageMembers.length ? option.purchase_option_name : undefined,
        referenceOnly: false,
        currency: MULTI_REGION_META[region].currency,
        priceMinor,
        initialPriceMinor: cents(option.original_price_in_cents),
        discountPercent: typeof option.discount_pct === 'number' ? option.discount_pct : 0,
        promoEndsAt: ends.length ? new Date(Math.min(...ends) * 1000).toISOString() : undefined,
      };
    }
  }
  return best ?? dlc;
}

export function storeItemIds(game: GameRecord) {
  return game.offers.map((o) => {
    if (o.id.includes('/free-')) return { appid: o.steamId };
    return o.entityKind === 'bundle' ? { bundleid: o.steamId } : { packageid: o.steamId };
  });
}

// Keep independently reviewed edition rights. Updating a price never transfers a
// package's grants to another region's different package ID.
export function refreshCatalogPrices(
  game: GameRecord,
  region: StoreRegion,
  items: unknown,
  html: ExtractedBundleInfo[],
  now: number,
) {
  const next = structuredClone(game);
  const meta = MULTI_REGION_META[region];
  const source = rows(items);
  const gaps = new Set<string>();
  const ids = storeItemIds(game);
  for (const [i, offer] of next.offers.entries()) {
    const free = 'appid' in ids[i];
    const type = free ? 0 : offer.entityKind === 'bundle' ? 2 : 1;
    const row = source.find((x) => x.id === offer.steamId && x.item_type === type);
    if (!row) {
      gaps.add('部分商品未返回新报价，仅保留有效期内的记录');
      continue;
    }
    const template = offer.prices[region] ?? offer.prices.CN;
    delete offer.prices[region];
    if (!row.visible || row.success !== 1) {
      gaps.add('本区部分版本未在售，不能沿用其他地区的价格');
      continue;
    }
    const option = object(row.best_purchase_option) ? row.best_purchase_option : {};
    const correctId = type === 2 ? option.bundleid === offer.steamId : option.packageid === offer.steamId;
    const confirmedFree =
      free &&
      row.is_free === true &&
      row.type === 4 &&
      object(row.related_items) &&
      row.related_items.parent_appid === game.appId &&
      !option.free_with_master_sub_appid;
    const priceMinor = confirmedFree
      ? 0
      : !free && correctId && !option.recurrence_info && option.user_can_purchase !== false
        ? readOptionPrice(option, region)
        : null;
    if (priceMinor === null || (type === 2 && option.must_purchase_as_set !== (offer.offerKind === 'together'))) {
      gaps.add('部分价格或购买条件未核实');
      continue;
    }
    const grants = new Set(offer.grants.map((g) => g.entitlementId));
    const listed = Array.isArray(row.included_appids) ? row.included_appids.filter(id) : [];
    if (!free && !listed.some((x) => grants.has('app/' + x))) {
      gaps.add('程序包未能核实对应授权');
      continue;
    }
    let completeItems: CompleteBundleItemPrice[] | undefined;
    if (offer.offerKind === 'complete') {
      const bundle = html.find((x) => x.id === offer.steamId);
      const raw = bundle?.bundleData?.m_rgItems ?? [];
      const previous = template?.completeItems ?? [];
      const verified: CompleteBundleItemPrice[] = [];
      for (const item of raw) {
        const group = previous.find((g) => g.packageId === item.m_nPackageID);
        const value = item.m_nFinalPriceWithBundleDiscount;
        if (
          !group ||
          !item.m_rgIncludedAppIDs?.length ||
          !item.m_rgIncludedAppIDs.every((x) => group.entitlementIds.includes('app/' + x)) ||
          !Number.isSafeInteger(value) ||
          value <= 0 ||
          !(value <= item.m_nFinalPriceInCents && item.m_nFinalPriceInCents <= item.m_nBasePriceInCents)
        )
          break;
        verified.push({
          ...group,
          priceMinor: value,
          basePriceMinor: item.m_nBasePriceInCents,
          finalPriceMinor: item.m_nFinalPriceInCents,
        });
      }
      if (
        !bundle ||
        (bundle.bundleData?.m_bMustPurchaseAsSet !== 0 && bundle.bundleData?.m_bMustPurchaseAsSet !== false) ||
        (bundle.officialCurrency && bundle.officialCurrency !== meta.currency) ||
        (bundle.officialPriceMinor && bundle.officialPriceMinor !== priceMinor) ||
        verified.length !== previous.length ||
        raw.length !== previous.length ||
        new Set(verified.map((g) => g.packageId)).size !== previous.length ||
        verified.reduce((s, g) => s + g.priceMinor, 0) !== priceMinor
      ) {
        gaps.add('动态捆绑包缺少可核对的分项价格');
        continue;
      }
      completeItems = verified;
    }
    const ends = rows(option.active_discounts)
      .map((d) => d.discount_end_date)
      .filter(id);
    const promoEndsAt = ends.length ? new Date(Math.min(...ends) * 1000).toISOString() : undefined;
    const storeUrl = new URL(offer.storeUrl);
    storeUrl.searchParams.set('cc', meta.cc);
    offer.prices[region] = {
      region,
      currency: meta.currency,
      priceMinor,
      initialPriceMinor: cents(option.original_price_in_cents),
      discountPercent: typeof option.discount_pct === 'number' ? option.discount_pct : 0,
      sourceLabel: 'Steam 商店 ' + region,
      sourceUrl: storeUrl.href,
      fetchedAt: new Date(now).toISOString(),
      validUntil: new Date(now + 15 * 60_000).toISOString(),
      promoEndsAt,
      purchasable: true,
      conditionNote: template?.conditionNote,
      completeItems,
      bundleDiscountPct: typeof option.bundle_discount_pct === 'number' ? option.bundle_discount_pct : undefined,
      isEstimated: offer.offerKind === 'complete',
    };
  }
  if (gaps.size) {
    next.dataTrust = 'partial';
    next.incompleteReason = [...gaps].join('。') + '。';
  }
  if (!next.supportedRegions.includes(region) && next.offers.some((o) => o.prices[region]))
    next.supportedRegions.push(region);
  return next;
}
