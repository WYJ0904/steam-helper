import type {
  Entitlement,
  EntitlementCategory,
  EvidenceRef,
  GameRecord,
  Offer,
  PriceSnapshot,
  StoreRegion,
  StoreScope,
} from '../types/catalog.js';
import { MULTI_REGION_META } from './regions.js';
import { readOptionPrice, parseBrowseItem } from './storeBrowse.js';
import { classifyDlcCategory, classifyEditionTier, type ExtractedBundleInfo } from './steamParser.js';
import { editionStatements, integratedContent, modeEvidence, playableRosters } from '../data/editionEvidence.js';

type Row = Record<string, unknown>;
const row = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const rows = (x: unknown) => (Array.isArray(x) ? x.filter(row) : []);
const id = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= 4294967295;
const ids = (x: unknown) => (Array.isArray(x) && x.every(id) ? [...new Set<number>(x)] : []);
const clean = (s: unknown) =>
  typeof s === 'string'
    ? s
        .replace(/\[[^\]]{1,600}\]|<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
const storeUrl = (kind: string, id: number, region: StoreRegion) =>
  'https://store.steampowered.com/' + kind + '/' + id + '/?cc=' + MULTI_REGION_META[region].cc + '&l=schinese';
const appKey = (n: number) => 'app/' + n;

interface Listing {
  kind: 'sub' | 'bundle';
  id: number;
  name: string;
  origin: number;
  price: number | null;
  initial: number | null;
  discount: number;
  end?: string;
  requiresAll?: boolean;
  isEdition: boolean;
  group: string;
  recurring: boolean;
  restricted: boolean;
  grants: number[];
}
export interface ListedApp {
  id: number;
  type: number;
  name: string;
  parent?: number;
  compatible: number[];
  description: string;
  summary?: string;
  includedUpdate?: boolean;
  free: boolean;
  upcoming: boolean;
  children: { id: number; name: string; parent?: number; type: number }[];
  offers: Listing[];
  linkedGames: number[];
  noteApps: number[];
  modes: string[];
  headerImage?: string;
}

// StoreBrowse works across all listed AppIDs, including hidden, retired, music and
// add-on rows. An association is not a sale, a right to play, or an entitlement.
export function listedApp(raw: unknown, appId: number, region: StoreRegion): ListedApp | null {
  if (
    !row(raw) ||
    !id(appId) ||
    raw.item_type !== 0 ||
    raw.id !== appId ||
    raw.appid !== appId ||
    raw.success !== 1 ||
    raw.visible !== true ||
    typeof raw.name !== 'string' ||
    !raw.name.trim() ||
    typeof raw.type !== 'number'
  )
    return null;
  const parts = row(raw.included_items) ? raw.included_items : {};
  const related = row(raw.related_items) ? raw.related_items : {};
  const parent = id(related.parent_appid) ? related.parent_appid : undefined;
  const children = rows(parts.included_apps).flatMap((c) => {
    if (
      c.item_type !== 0 ||
      c.success !== 1 ||
      c.visible === false ||
      !id(c.id) ||
      c.id !== c.appid ||
      typeof c.name !== 'string' ||
      typeof c.type !== 'number'
    )
      return [];
    const rel = row(c.related_items) ? c.related_items.parent_appid : undefined;
    return [{ id: c.id, name: c.name.trim(), type: c.type, parent: id(rel) ? rel : undefined }];
  });
  const offers: Listing[] = [];
  for (const option of rows(raw.purchase_options)) {
    const bundle = id(option.bundleid);
    const key = bundle ? option.bundleid : option.packageid;
    if (!id(key) || !clean(option.purchase_option_name)) continue;
    const data = rows(bundle ? parts.included_bundles : parts.included_packages).find(
      (s) => s.item_type === (bundle ? 2 : 1) && s.id === key && s.success === 1,
    );
    const ends = rows(option.active_discounts)
      .map((d) => d.discount_end_date)
      .filter(id);
    const initial = Number(option.original_price_in_cents);
    const price = readOptionPrice(option, region);
    const name = clean(option.purchase_option_name);
    offers.push({
      kind: bundle ? 'bundle' : 'sub',
      id: key,
      name,
      origin: appId,
      price,
      initial: Number.isSafeInteger(initial) && initial > 0 ? initial : null,
      discount: typeof option.discount_pct === 'number' ? option.discount_pct : 0,
      end: ends.length ? new Date(Math.min(...ends) * 1000).toISOString() : undefined,
      isEdition: option.is_edition === true,
      requiresAll: typeof option.must_purchase_as_set === 'boolean' ? option.must_purchase_as_set : undefined,
      group: typeof option.package_group === 'string' ? option.package_group : '',
      recurring: !!option.recurrence_info || !!(option.free_with_master_sub_appid && !price),
      restricted:
        option.user_can_purchase === false || !!option.is_free_license || classifyEditionTier(name) === 'demo',
      grants: ids(data?.included_appids),
    });
  }
  const notes = rows(raw.purchase_notes).flatMap((n) =>
    typeof n.text_bbcode === 'string'
      ? [...n.text_bbcode.matchAll(/\[url=https:\/\/store\.steampowered\.com\/app\/(\d+)\b/gi)]
          .map((m) => Number(m[1]))
          .filter(id)
      : [],
  );
  const header = row(raw.assets) ? raw.assets.header : undefined;
  const headerImage =
    typeof header === 'string' && /^(?:[a-f0-9]{40}\/)?header(?:_[a-z]+)?\.(?:jpg|png)$/i.test(header)
      ? 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + appId + '/' + header
      : undefined;
  const includedUpdate = rows(raw.purchase_notes).some(
    (note) =>
      note.type === 1 &&
      /(?:is a free update that is automatically included in .{2,120} on Steam\b|是.{0,8}免费更新[，,]自动包含在.{2,80}(?:本体|基础游戏)中)/i.test(
        clean(note.text_bbcode),
      ),
  );
  const summary = clean(row(raw.basic_info) ? raw.basic_info.short_description : '');
  const description = [summary, clean(raw.full_description_bbcode)].filter(Boolean).join(' ');
  const modes = [
    [/剧情战役|合作战役|单人战役|\bcampaign\b|战役模式/i, '战役'],
    [/多人游戏|多人模式|多人对战|\bmultiplayer\b/i, '多人模式'],
    [/丧尸模式|僵尸模式|\bzombies\b/i, '丧尸模式'],
    [/无人区|\bdmz\b/i, '无人区'],
    [/生存游戏|大逃杀|战斗竞技场|battle royale/i, '生存竞技'],
  ] as const;
  const options = rows(raw.purchase_options);
  const temporary = options.some(
    (o) => o.is_free_license && ['demo', 'partial'].includes(classifyEditionTier(clean(o.purchase_option_name))),
  );
  const membershipOnly =
    options.length > 0 && options.every((o) => o.recurrence_info || o.free_with_master_sub_appid);
  const upcoming = row(raw.release) && raw.release.is_coming_soon === true;
  return {
    id: appId,
    name: raw.name.trim(),
    headerImage,
    parent,
    type: raw.type,
    compatible: ids(related.dlc_parent_appids),
    description,
    summary,
    includedUpdate,
    upcoming,
    free:
      raw.is_free === true &&
      !membershipOnly &&
      !temporary &&
      !/^(?:demo|partial)$/.test(classifyEditionTier(raw.name)) &&
      !upcoming &&
      !raw.free_weekend &&
      !raw.free_weekend_end &&
      !raw.best_purchase_option,
    children,
    offers,
    noteApps: notes,
    linkedGames: raw.type === 0 ? (parseBrowseItem(raw, appId, region)?.launcherIds ?? []) : [],
    modes: modes.filter(([re]) => re.test(description)).map(([, label]) => label),
  };
}

export function linkedTitleIds(main: ListedApp, dlcs: ListedApp[]) {
  if (main.linkedGames.length < 2) return [];
  const refs = [
    ...main.linkedGames,
    ...main.noteApps,
    ...dlcs.filter((d) => d.parent === main.id).flatMap((d) => d.compatible),
  ];
  return [...new Set(refs.filter((n) => n !== main.id))].slice(0, 16);
}

export function linkedDlcIds(main: ListedApp, items: ListedApp[], listed: number[]) {
  const seen = new Set(listed);
  // This is a discovery queue, not an entitlement assertion. Only one hop, bounded.
  const result = new Set<number>();
  for (const a of [main, ...items]) {
    if (a !== main && a.parent !== main.id) continue;
    for (const child of a.children) {
      if (child.type === 4 && child.parent === main.id && !seen.has(child.id)) result.add(child.id);
    }
  }
  return [...result].sort((a, b) => a - b);
}

export function largeCategory(app: ListedApp): EntitlementCategory {
  const n = app.name;
  const d = app.description;
  // Classify purpose only. The offer graph below uses Steam's explicit membership lists.
  if (
    app.type === 11 ||
    /soundtrack|原声|音乐包|music pack|\bradio\b|电台|音乐集|艺术集|digital artbook|comic book|digital book|e-book|history lessons|songs of|tunes$|\bfm$/i.test(
      n,
    )
  )
    return 'audio_art';
  if (
    /战斗通行证|battle pass|点数|coins?\b|credits?\b|模拉币|虚拟货币|auric cells|tokens?\b/i.test(n) ||
    /(?:\d+\s*点[^。]{0,25}点数|[0-9,]+\s*(?:COD Points|CP\b|模拉币))/i.test(d)
  )
    return 'consumable';
  if (
    /双倍.{0,6}代币|泡泡糖|double.{0,10}XP tokens?/i.test(d) &&
    /武器蓝图|外观|装备迷彩|挂件|skin|blueprint/i.test(d)
  )
    return 'cosmetic_bundle';
  if (
    /故事包|story pack|narrative|剧情扩展|campaign|heist(?! sound)|劫案|劫掠任务|剧情任务/i.test(n) ||
    /新劫案|(?:new|classic|two|return of .{0,9}) heists?\b|全新剧情战役|独立剧情|完整剧情任务|开始.{0,6}调查.{0,24}谜团|加入.{1,26}解锁任务|(?:new storyline|story missions?|campaign add-on|full campaign|new narrative content)\b/i.test(
      d,
    )
  )
    return 'story';
  if (/卡车轮胎|驱动轮轮胎|拖挂轮胎|in[- ]game (?:historical )?(?:monuments|buildings)|游戏内.{0,6}建筑/i.test(d))
    return 'gameplay';
  if (
    /paint jobs?|livery|vinyl wrap|cabin accessories|costumes?|skin pack|outfits?|cosmetic|weapon colors?|tattoo|attire|hairstyles?|clothing|portraits?|garments?|tailor pack|sprite pack|unit pack|tuning pack|window flags|charity pack|steering creations|fan pack|fashion of|couture of|纹章|彩绘|涂装|喷漆|时装|装扮|发型|服饰|贴花|外观|装饰品/i.test(
      n,
    )
  )
    return 'cosmetic';
  if (
    /地图包|地图扩展|卡车|新区域|新地图|角色包|map pack|road trip|heav[y] cargo|trailer|weapon pack|smuggler pack|mod pack|character pack|coaches|cargo pack|dual pack|season \d+[:：]|species pack|资料片|扩充包|扩展包|scenario pack|immersion pack|^expansion - /i.test(
      n,
    ) ||
    /全新载具|包含.{0,25}(?:车辆|新地图)|扩充.{0,22}车库|经营餐厅|新增职业|新互动|吸尘器|扩充.{0,12}游戏玩法|培养.{0,12}技能|精进.{0,12}技能|互动物品|解锁.{0,8}技能|新卡车|新型卡车|(?:introducing|welcome|drive|presents|addition of).{0,55}(?:truck|truckers|DAF XG)|筹划和举办|新吸引力|新杀手|逃生者|全新角色|新角色|新载具/i.test(
      d,
    )
  )
    return 'gameplay';
  if (
    /电台|音轨|首(?:歌|乐|原)|广播频道|\bmusic station\b|\bradio\b|播放列表|广播站|热门歌曲|聆听.{0,10}首/i.test(
      app.summary || d.slice(0, 170),
    ) &&
    !/新玩法|新系统|新机制|新区域|新建筑|全新地图/i.test(d)
  )
    return 'audio_art';
  if (
    /套件包|^content pack - |creator pack: (?:holy buildings|medieval monuments|east asian wonders)|edition upgrade|豪华版升级|服饰包|服装包|装饰包|外观包/i.test(
      n,
    ) ||
    (/武器迷彩|特遣队员外观|武器挂件|贴纸|服装套装|涂装|服饰包|外观包|装饰包|游戏内外观|装饰服饰/i.test(d) &&
      !/新角色|全新地图|新地图|全新机制|新玩法|新互动|卡车配备|重型卡车|新增.{0,8}技能|新载具/.test(d))
  )
    return 'cosmetic';
  if (/\bchapter\b|expansion|赛季|season \d/i.test(n)) return 'gameplay';
  return classifyDlcCategory(n);
}

const trial = (a: ListedApp) => /(?:\b(?:demo|trial|playtest|open beta)\b|试玩|公测|测试版|试用版)/i.test(a.name);

export function membershipStats(main: ListedApp, dlcs: ListedApp[], listedIds: number[]): StoreScope {
  const listed = [...new Set(listedIds)];
  const map = new Map(dlcs.map((d) => [d.id, d]));
  const excluded: StoreScope['excluded'] = [];
  const verifiedIds: number[] = [];
  for (const n of listed) {
    const x = map.get(n);
    const reason = !x
      ? '本区未返回可核实的商品'
      : x.parent !== main.id
        ? '所属游戏不同或无法核实'
        : x.type !== 4
          ? x.type === 11
            ? '原声带单列'
            : '不是 DLC'
          : x.offers.length && x.offers.every((o) => o.recurring)
            ? '仅订阅'
            : trial(x)
              ? '试玩或测试内容'
              : x.upcoming
                ? x.offers.some((o) => o.price)
                  ? '未发售，可通过预购获得'
                  : '未开放预购'
                : largeCategory(x) === 'consumable'
                  ? '点数、消耗品或混合包'
                  : '';
    if (reason) excluded.push({ appId: n, name: x?.name ?? 'AppID ' + n, reason });
    else verifiedIds.push(n);
  }
  return { listedIds: listed, verifiedIds, excluded, otherOffers: [] };
}

export function externalParents(main: ListedApp, items: ListedApp[]) {
  const ids = new Set<number>();
  for (const a of [main, ...items]) {
    if (a !== main && a.parent !== main.id) continue;
    for (const d of a.children) if (d.type === 4 && d.parent && d.parent !== main.id) ids.add(d.parent);
  }
  return [...ids].slice(0, 5);
}

export interface CollectionInput {
  relatedGames?: ListedApp[];
  main: ListedApp;
  listedIds: number[];
  items: ListedApp[];
  bundles: ExtractedBundleInfo[];
  region: StoreRegion;
  timestamp: number;
  headerImage?: string;
  englishName?: string;
  publisher?: string;
  developers?: string;
  shortDescription?: string;
  releaseDate?: string;
  launcherId?: number;
  linkedIds?: number[];
}

function priceOf(o: Listing, region: StoreRegion, now: number): PriceSnapshot {
  return {
    region,
    currency: MULTI_REGION_META[region].currency,
    priceMinor: o.price,
    initialPriceMinor: o.initial,
    discountPercent: o.discount,
    sourceLabel: 'Steam 商店 · ' + region,
    sourceUrl: storeUrl('app', o.origin, region),
    fetchedAt: new Date(now).toISOString(),
    validUntil: new Date(now + 15 * 60_000).toISOString(),
    promoEndsAt: o.end,
    purchasable: o.price !== null && !o.recurring && !o.restricted,
  };
}

function attachBreakdown(snapshot: PriceSnapshot, listing: Listing, detail?: ExtractedBundleInfo) {
  const items = detail?.bundleData?.m_rgItems;
  const rule = detail?.bundleData?.m_bMustPurchaseAsSet;
  if (
    !Array.isArray(items) ||
    !items.length ||
    !items.every(row) ||
    !detail ||
    detail.id !== listing.id ||
    listing.requiresAll === undefined ||
    (detail.officialCurrency && detail.officialCurrency !== snapshot.currency) ||
    ![0, 1, true, false].includes(rule as boolean | number) ||
    Boolean(rule) !== listing.requiresAll ||
    (detail.officialPriceMinor && detail.officialPriceMinor !== listing.price) ||
    new Set(items.map((i) => i.m_nPackageID)).size !== items.length
  )
    return false;
  const groups = [];
  for (const x of items) {
    const apps = ids(x.m_rgIncludedAppIDs);
    const base = x.m_nBasePriceInCents,
      final = x.m_nFinalPriceInCents,
      paid = x.m_nFinalPriceWithBundleDiscount;
    if (
      !apps.length ||
      !id(x.m_nPackageID) ||
      ![base, final, paid].every(Number.isSafeInteger) ||
      paid < 0 ||
      final < paid ||
      base < final ||
      (paid === 0 && (final !== 0 || base !== 0))
    )
      return false;
    groups.push({
      packageId: x.m_nPackageID,
      entitlementIds: apps.map(appKey),
      priceMinor: paid,
      basePriceMinor: base,
      finalPriceMinor: final,
      isBundleIncludedZero: paid === 0,
    });
  }
  const members = [...new Set(items.flatMap((i) => i.m_rgIncludedAppIDs))];
  if (
    listing.grants.some((n) => !members.includes(n)) ||
    groups.reduce((s, i) => s + i.priceMinor, 0) !== listing.price
  )
    return false;
  if (!listing.requiresAll) snapshot.completeItems = groups;
  listing.grants = members;
  return true;
}

export function buildStoreGame(input: CollectionInput): GameRecord {
  const { main, region, timestamp, launcherId } = input;
  const base = appKey(main.id);
  const verifiedAt = new Date(timestamp).toISOString();
  const url = storeUrl('app', main.id, region);
  const evidence = (sourceUrl: string, sourceLabel = 'Steam 商品授权'): EvidenceRef => ({
    sourceUrl,
    sourceLabel,
    region,
    verifiedAt,
    humanVerified: false,
  });
  const gaps = new Set<string>();
  const owned = new Map<string, Entitlement>();
  const offers = new Map<string, Offer>();
  const verified = input.items.filter(
    (x) =>
      (x.type === 4 || x.type === 11) &&
      (x.parent === main.id || (launcherId && x.parent === launcherId && x.compatible.includes(main.id))),
  );
  const scope = membershipStats(
    main,
    launcherId ? verified.map((a) => ({ ...a, parent: main.id })) : input.items,
    input.listedIds,
  );
  scope.linkedIds = input.linkedIds ?? [];
  if (launcherId) {
    scope.launcherId = launcherId;
    scope.requiresLauncher = main.parent === launcherId;
    const modes = modeEvidence.find((m) => m.baseId === main.id);
    scope.modes = [...new Set([...(modes?.modes ?? []), ...main.modes])];
    scope.modesSource = modes?.source;
  }
  const listingIds = new Set(input.listedIds);
  const unresolved = [...input.listedIds, ...scope.linkedIds].filter(
    (x) => !input.items.some((item) => item.id === x),
  );
  if (unresolved.length) {
    gaps.add('有 ' + unresolved.length + ' 项未能从 Steam 核对，可重试');
    scope.retryAt = timestamp + 60000;
  }
  const info = new Map<number, ListedApp['children'][number]>();
  for (const a of [main, ...verified])
    for (const child of a.children) if (!info.has(child.id)) info.set(child.id, child);
  const add = (n: number, name: string, category: EntitlementCategory, foreign = false) => {
    const isMain = n === main.id;
    const ent: Entitlement = {
      id: appKey(n),
      appId: n,
      nameZh: name,
      nameEn: name,
      category,
      isCrossGame: foreign || undefined,
      parentAppId: isMain ? undefined : foreign ? info.get(n)?.parent : main.id,
      playability: !isMain && !foreign ? 'requires_base' : undefined,
      evidence: evidence(storeUrl('app', n, region), 'Steam 商店关联'),
    };
    owned.set(ent.id, ent);
    return ent;
  };
  const mainEnt = add(main.id, main.name, 'base');
  mainEnt.isFree = main.free;
  for (const a of verified) {
    const e = add(a.id, a.name, largeCategory(a));
    e.isFree = a.free;
    if (a.type === 11) {
      e.playability = 'standalone';
      e.availabilityReason = '独立原声，无需购买游戏本体';
    }
    e.compatibleTitles = a.compatible;
    if (
      a.includedUpdate &&
      a.type === 4 &&
      a.parent === main.id &&
      !a.upcoming &&
      a.offers.every((o) => o.grants.includes(main.id))
    ) {
      e.includedInBase = true;
      e.availability = 'included';
      e.availabilityReason = 'Steam 明示随本体自动获得，无需另行领取';
      e.evidence = evidence(storeUrl('app', a.id, region), 'Steam 购买说明');
      (mainEnt.includes ??= []).push(e.id);
      continue;
    }
    const condition = a.description.match(
      /(?:要运行此\s*DLC[，,]\s*你需要拥有|必须拥有|requires? ownership of)\s*[《“"]?([^。》”"\n]{1,90}(?:Ultimate Edition|Deluxe Edition|Gold Edition|终极版|豪华版|黄金版))/i,
    );
    if (condition && a.type === 4) {
      e.playability = 'unverified';
      e.availabilityReason = '介绍另要求 ' + condition[1] + '，普通本体能否游玩待确认';
      gaps.add(a.name + ' 的游玩条件待核实，未作为必玩项');
    }
    e.isPreorder = (a.upcoming && a.offers.some((o) => o.price)) || undefined;
    if (trial(a)) {
      e.availability = 'timed';
      e.availabilityReason = '公开测试或试玩，不代表完整游戏授权';
      continue;
    }
    const subscription = a.offers.length > 0 && a.offers.every((p) => p.recurring);
    const currency =
      /点数|coins?|credits?|points/i.test(a.name) &&
      a.offers.length > 1 &&
      a.offers.every((o) => o.grants.length === 1 && o.grants[0] === a.id);
    if (currency) {
      e.availability = 'timed';
      e.availabilityReason = '游戏内货币，面额和单价见单独列出的商品';
      continue;
    }
    if (
      subscription ||
      (a.upcoming && !a.offers.some((o) => o.price)) ||
      (a.type === 4 && /战斗通行证|battle pass/i.test(a.description) && e.category === 'consumable')
    ) {
      e.availability = subscription || !a.upcoming ? 'timed' : 'upcoming';
      e.availabilityReason = subscription
        ? '按期订阅，不提供永久授权'
        : a.upcoming
          ? '尚未发售，未开放预购'
          : '赛季权益，先确认本赛季是否已领取';
    }
  }
  const remember = (o: Listing, reason: string, group: StoreScope['otherOffers'][number]['group']) => {
    const key = o.kind + '/' + o.id;
    if (!scope.otherOffers.some((x) => x.id === key))
      scope.otherOffers.push({
        id: key,
        name: o.name,
        url: storeUrl(o.kind, o.id, region),
        priceMinor: o.price,
        group,
        reason,
        originId: o.origin,
        validUntil: new Date(Math.min(timestamp + 900000, o.end ? Date.parse(o.end) : Infinity)).toISOString(),
      });
  };
  const addFree = (n: number, name: string) => {
    const source = storeUrl('app', n, region);
    const key = 'app/free-' + n;
    offers.set(key, {
      id: key,
      entityKind: 'app',
      steamId: n,
      nameZh: name,
      nameEn: name,
      offerKind: 'fixed',
      editionTier: n === main.id ? 'base' : 'dlc',
      isEditionPreset: n === main.id,
      storeUrl: source,
      grants: [{ entitlementId: appKey(n), evidence: evidence(source, 'Steam 免费许可') }],
      requires: n === main.id || owned.get(appKey(n))?.playability === 'standalone' ? [] : [base],
      prices: {
        [region]: {
          region,
          currency: MULTI_REGION_META[region].currency,
          priceMinor: 0,
          fetchedAt: verifiedAt,
          validUntil: new Date(timestamp + 900000).toISOString(),
          purchasable: true,
          sourceLabel: 'Steam 免费许可',
          sourceUrl: source,
        },
      },
    });
  };
  if (main.free) addFree(main.id, main.name);
  for (const d of verified) if (d.free && !owned.get(appKey(d.id))?.availability) addFree(d.id, d.name);
  // A regional selling package can differ from the durable ownership key.
  // Permission to equate those two requires explicit, dated edition evidence.
  const statements = editionStatements
    .filter((x) => x.baseId === main.id && x.markets.includes(region))
    .map((x) => ({
      ...x,
      ...x.regionalSkus?.[region],
      rightId: x.editionId,
      source: storeUrl('app', main.id, region),
    }));
  const active = new Set(
    main.offers
      .filter((o) => o.kind === 'sub' && o.grants.includes(main.id) && o.price && !o.restricted)
      .map((o) => o.id),
  );
  const bundles = new Map(input.bundles.map((b) => [b.id, b]));
  const all = new Map<string, Listing>();
  const conflicts = new Set<string>();
  for (const x of [main, ...verified])
    for (const o of x.offers) {
      const key = o.kind + '/' + o.id;
      if (conflicts.has(key)) continue;
      const previous = all.get(key);
      if (previous?.price && o.price && previous.price !== o.price) {
        conflicts.add(key);
        all.delete(key);
        remember({ ...o, price: null }, '本区两个商店入口的报价不一致，请核实', 'unverified');
        gaps.add('同一商品存在不一致的报价');
        continue;
      }
      if (!previous || (!previous.price && o.price) || (!previous.grants.length && o.grants.length && o.price))
        all.set(key, { ...o });
    }
  for (const [key, o] of all) {
    if (o.recurring) {
      remember(o, '需持续订阅或会员资格，不作为永久买断', 'subscription');
      continue;
    }
    if (o.restricted) {
      if (o.price) remember(o, '本区账号资格待确认', 'unverified');
      continue;
    }
    if (
      /points|currency|点数/i.test(o.group) ||
      (o.grants.length === 1 &&
        !o.grants.includes(main.id) &&
        /点数|COD Points/i.test(o.name) &&
        !listingIds.has(o.origin))
    ) {
      remember(
        o.grants.length === 1 ? { ...o, origin: o.grants[0] } : o,
        '游戏内货币，不授予战役或多人模式',
        'currency',
      );
      continue;
    }
    const edition =
      o.kind === 'sub' ? statements.find((e) => e.editionId === o.id && active.has(e.editionId)) : undefined;
    const upgrade =
      o.kind === 'sub'
        ? statements.find(
            (e) => e.upgradeId === o.id && e.standardId && active.has(e.standardId) && active.has(e.editionId),
          )
        : undefined;
    const quote = priceOf(o, region, timestamp);
    const members = new Set(o.grants.map(appKey));
    const isBundle = o.kind === 'bundle';
    const fullBreakdown = !isBundle || attachBreakdown(quote, o, bundles.get(o.id));
    if (isBundle && fullBreakdown) for (const n of o.grants) members.add(appKey(n));
    const mainGranted = members.has(base);
    const listedTier = classifyEditionTier(o.name, main.name, true);
    if (mainGranted && (listedTier === 'partial' || listedTier === 'upgrade')) {
      remember(o, '仅标为部分章节或升级，不能据此确认包含完整本体', 'unverified');
      gaps.add('未将章节版或升级包当成完整本体');
      continue;
    }
    if (edition?.includedIds?.every((id) => owned.has(appKey(id)))) {
      for (const id of edition.includedIds) members.add(appKey(id));
    }
    const bonus = edition ?? upgrade;
    if (bonus?.extras && ((edition && mainGranted) || (upgrade && !members.size))) {
      const eid = 'scope/' + main.id + '/edition/' + bonus.rightId;
      owned.set(eid, {
        id: eid,
        nameZh: bonus.extras,
        nameEn: bonus.extras,
        category: 'cosmetic',
        parentAppId: main.id,
        evidence: { ...evidence(bonus.source, 'Steam 版本说明'), verifiedAt: bonus.checked },
      });
      members.add(eid);
    }
    if (!members.size || (!upgrade && ![...members].some((x) => owned.has(x) && !owned.get(x)?.isCrossGame))) {
      remember(o, '未核实与当前作品的授权关系，不计入方案', 'unverified');
      gaps.add('存在授权范围未明的商品');
      continue;
    }
    if (isBundle && o.requiresAll === undefined) {
      remember(o, '未核实捆绑包购买限制', 'unverified');
      gaps.add('捆绑包规则待核对');
      continue;
    }
    const entitlementIds = [...members];
    for (const n of o.grants) {
      if (owned.has(appKey(n))) continue;
      const meta = info.get(n);
      const related = meta?.type === 4 && meta.parent === main.id && !launcherId;
      const e = add(
        n,
        meta?.name || '未单独公开的随包内容 · AppID ' + n,
        related ? classifyDlcCategory(meta.name) : 'unknown',
        !!meta && !related,
      );
      if (!meta) {
        e.isUnlisted = true;
        e.availability = 'included';
        e.evidence = evidence(storeUrl(o.kind, o.id, region), 'Steam 套装明细');
        gaps.add('套装含未单独公开的内容，未计入可选 DLC');
      }
      if (related && !listingIds.has(n)) {
        e.availability = 'included';
        e.availabilityReason = '商店套装列出，单品目录未单列';
      }
    }
    const foreign = entitlementIds.some((id) => owned.get(id)?.isCrossGame);
    const unlock =
      !!upgrade ||
      (!mainGranted && members.size === 1 && /edition upgrade|deluxe upgrade|豪华版升级/i.test(o.name));
    const isSingle = members.size === 1;
    const descriptionOnly =
      mainGranted && isSingle && (listedTier === 'deluxe' || /金库版|vault edition/i.test(o.name));
    const tier = unlock
      ? 'upgrade'
      : foreign
        ? 'collection'
        : mainGranted
          ? isSingle && !descriptionOnly
            ? 'base'
            : 'deluxe'
          : isSingle
            ? 'dlc'
            : 'expansion';
    const source = storeUrl(o.kind, o.id, region);
    const listed = entitlementIds.map((entitlementId) => ({
      entitlementId,
      evidence: o.grants.some((n) => appKey(n) === entitlementId)
        ? evidence(source)
        : evidence(bonus?.source ?? url, 'Steam 版本说明'),
    }));
    const origin = owned.get(appKey(o.origin));
    const independent = entitlementIds.every((key) => owned.get(key)?.playability === 'standalone');
    const requires = mainGranted || independent ? [] : [base];
    // Cross-game DLC packs are not standalone. A parent present in the
    // same purchase satisfies its own DLC. Others must be owned first.
    for (const key of entitlementIds) {
      const entitlement = owned.get(key);
      const parent = entitlement?.parentAppId;
      if (!entitlement?.isCrossGame || !parent || members.has(appKey(parent)) || requires.includes(appKey(parent)))
        continue;
      requires.push(appKey(parent));
      if (!owned.has(appKey(parent))) {
        const related = input.relatedGames?.find((g) => g.type === 0 && g.id === parent);
        add(parent, related?.name ?? '关联游戏本体 · AppID ' + parent, 'base', true);
      }
    }
    if (!mainGranted && isSingle && origin?.availability === 'timed') {
      remember(o, origin.availabilityReason ?? '限时内容', 'season');
      continue;
    }
    if (!quote.priceMinor) {
      remember(o, '未返回可校验的本区金额', 'unverified');
      gaps.add('部分在售选项缺少可核实的金额');
      continue;
    }
    if (isBundle && !fullBreakdown) {
      scope.retryAt = timestamp + 60_000;
      gaps.add('部分捆绑包只有公开总价，个人补齐价需在 Steam 确认');
      quote.conditionNote = '未核实分项与购买规则，仅供参考';
      quote.isEstimated = true;
      quote.purchasable = false;
    }
    if (descriptionOnly) {
      gaps.add('部分版本的额外授权未完全公开');
      quote.purchasable = false;
    }
    const playNote = entitlementIds
      .map((key) => owned.get(key))
      .find((e) => e?.playability === 'unverified')?.availabilityReason;
    const offer: Offer = {
      id: key,
      entityKind: o.kind,
      steamId: o.id,
      nameZh: o.name,
      nameEn: o.name,
      storeUrl: source,
      offerKind: isBundle ? (o.requiresAll ? 'together' : 'complete') : 'fixed',
      editionTier: tier,
      grants: listed,
      requires,
      blockedBy: edition && mainGranted && o.grants.length === 1 ? base : undefined,
      isEditionPreset:
        !foreign && fullBreakdown && (mainGranted || (!isSingle && !isBundle) || unlock || o.isEdition),
      contentsIncomplete: descriptionOnly || !fullBreakdown,
      purchaseEligibility: unlock
        ? 'verified_required'
        : descriptionOnly
          ? 'unverified'
          : requires.length
            ? 'verified_required'
            : 'verified_none',
      grantsBaseCampaign: mainGranted,
      prices: { [region]: quote },
      warnsOnPartialOwned: !isSingle && !isBundle,
      purchaseNote:
        playNote ??
        (upgrade
          ? '仅适用于同一平台已购标准版，不含游戏本体。'
          : bonus?.extras
            ? '包含一个赛季的权益，使用前请确认领取状态。'
            : undefined),
    };
    if (isBundle && !o.requiresAll) quote.isEstimated = true;
    offers.set(key, offer);
    // Ownership of a pass is transitive only when the same priced package
    // explicitly contains the pass application and all referenced add-ons.
    if (!mainGranted && !isBundle && !foreign && members.size > 1) {
      const marker = entitlementIds.filter((id) => {
        const child = verified.find((d) => appKey(d.id) === id);
        return (
          child &&
          child.name.normalize('NFKC') === o.name.normalize('NFKC') &&
          child.offers.some((opt) => opt.kind === 'sub' && opt.id === o.id) &&
          /season +pass|expansion +pass|year +[0-9]+ +pass|扩展通行证|年票|季票/i.test(child.description)
        );
      });
      if (marker.length === 1) {
        const pass = owned.get(marker[0])!;
        pass.category = 'season_pass';
        pass.includes = entitlementIds.filter((id) => id !== pass.id);
        pass.containsStory = pass.includes.some((id) => owned.get(id)?.category === 'story');
        pass.evidence = evidence(source, 'Steam 程序包包含清单');
      }
    }
  }
  // The HTML for a bundle can disclose a pending license not yet listed
  // in the nested package. Carry the right only on a verified match by
  // package ID, line amount, and a superset of the confirmed public apps.
  for (const pack of offers.values()) {
    for (const line of pack.prices[region]?.completeItems ?? []) {
      const fixed = offers.get('sub/' + line.packageId);
      if (
        !fixed ||
        fixed.prices[region]?.priceMinor !== line.finalPriceMinor ||
        !fixed.grants.every((g) => line.entitlementIds.includes(g.entitlementId))
      )
        continue;
      for (const key of line.entitlementIds) {
        if (!owned.get(key)?.isUnlisted || fixed.grants.some((g) => g.entitlementId === key)) continue;
        fixed.grants.push({ entitlementId: key, evidence: evidence(pack.storeUrl, 'Steam 套装内同一程序包') });
      }
    }
  }
  for (const row of integratedContent.filter((s) => s.baseId === main.id)) {
    for (const id of row.ids) {
      const child = owned.get(appKey(id));
      if (!child || child.isCrossGame) continue;
      child.includedInBase = true;
      child.availability = 'included';
      child.availabilityReason = '发行商已并入本体，无需另购';
      child.evidence = evidence(row.source, '发行商公告');
      (mainEnt.includes ??= []).push(child.id);
    }
  }
  for (const roster of playableRosters.filter((x) => x.baseId === main.id)) {
    for (const [id, members] of roster.members) {
      const child = owned.get(appKey(id));
      if (!child || child.isCrossGame || !verified.some((d) => d.id === id)) continue;
      child.category = 'gameplay';
      child.hasDistinctLicense = true;
      child.includes = members.map((name) => {
        const eid = 'scope/' + main.id + '/character/' + encodeURIComponent(name);
        if (!owned.has(eid))
          owned.set(eid, {
            id: eid,
            nameZh: name,
            nameEn: name,
            category: 'gameplay',
            isPlayableComponent: true,
            availability: 'included',
            parentAppId: main.id,
            evidence: evidence('https://store.steampowered.com/app/' + id + '/?l=english', 'Steam 角色清单'),
          });
        return eid;
      });
    }
  }
  // Put the basic license before upgrades and collections regardless of API order.
  const sorted = [...offers.values()].sort(
    (a, b) => Number(b.editionTier === 'base') - Number(a.editionTier === 'base'),
  );
  const direct = new Set(sorted.filter((o) => o.grants.length === 1).map((o) => o.grants[0].entitlementId));
  const bonusItems = new Set(
    sorted.flatMap(
      (o) =>
        o.prices[region]?.completeItems?.filter((g) => g.isBundleIncludedZero).flatMap((g) => g.entitlementIds) ??
        [],
    ),
  );
  const sold = new Set(
    sorted
      .filter((o) => o.offerKind !== 'complete' || !o.contentsIncomplete)
      .flatMap((o) => o.grants.map((g) => g.entitlementId)),
  );
  for (const e of owned.values()) {
    if (e.isCrossGame || e.availability) continue;
    e.availability = direct.has(e.id) ? 'direct' : sold.has(e.id) ? 'included' : 'unavailable';
    if (
      bonusItems.has(e.id) &&
      !direct.has(e.id) &&
      !sorted.some(
        (o) =>
          o.grants.some((g) => g.entitlementId === e.id) &&
          (o.offerKind !== 'complete' ||
            o.prices[region]?.completeItems?.some((g) => g.entitlementIds.includes(e.id) && g.priceMinor > 0)),
      )
    ) {
      e.isBundleBonus = true;
      e.availabilityReason = '仅随套装附赠，不单卖或单独免费领取，未作为必购目标';
    }
    if (e.availability === 'unavailable') {
      e.availabilityReason = 'Steam 未列出可核实的本区买断选项';
      gaps.add('部分内容暂无本区永久购买途径');
    }
  }
  if (sorted.some((o) => o.grants.some((g) => g.evidence.sourceLabel === 'Steam 版本说明')))
    gaps.add('含商店版本说明列出的权益，请在结算时复核');
  if ([...owned.values()].some((e) => !e.isCrossGame && e.category === 'gameplay'))
    gaps.add('剧情范围按商店说明归类，可在清单中自选');
  return {
    appId: main.id,
    slug: 'app-' + main.id,
    nameZh: main.name,
    nameEn: input.englishName ?? main.name,
    aliases: [],
    shortSummary: input.shortDescription ?? main.description.slice(0, 180),
    publisher: input.publisher ?? '',
    developer: input.developers ?? '',
    releaseDate: input.releaseDate ?? '',
    headerImage:
      input.headerImage ??
      main.headerImage ??
      'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + main.id + '/header.jpg',
    imageAttribution: 'Steam',
    storeUrl: url,
    catalogVerifiedAt: verifiedAt,
    catalogMode: 'dynamic',
    supportedRegions: [region],
    storeScope: scope,
    baseEntitlementId: base,
    totalDlcCount: scope.verifiedIds.length,
    entitlements: [...owned.values()],
    offers: sorted,
    caveats: ['仅比较本区公开可核实的选项。个人优惠和购买限制以 Steam 结算页为准。'],
    dataTrust: gaps.size ? 'partial' : sorted.some((o) => o.offerKind === 'complete') ? 'estimated' : 'complete',
    evidenceGaps: [...gaps],
    incompleteReason: [...gaps].join('。') || undefined,
  };
}

// A mention can flag conflicting evidence for review, but cannot grant a
// license or make an item a purchase target. Require the complete work title.
export function reconcileTitleNotices(game: GameRecord, items: ListedApp[], region: StoreRegion) {
  const scope = game.storeScope;
  if (!scope?.launcherId) return;
  const key = (s: string) =>
    s
      .replace(/[®™]/g, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]+/gu, '');
  const name = key(game.nameZh);
  if (name.length < 6) return;
  for (const d of items) {
    if (
      d.parent !== scope.launcherId ||
      !d.compatible.length ||
      d.compatible.includes(game.appId) ||
      !key(d.summary ?? '').includes(name)
    )
      continue;
    for (const o of d.offers) {
      const id = o.kind + '/' + o.id;
      if (
        o.kind !== 'sub' ||
        !o.price ||
        o.restricted ||
        o.recurring ||
        !o.grants.includes(d.id) ||
        scope.otherOffers.some((x) => x.id === id) ||
        game.offers.some((p) => p.id === id)
      )
        continue;
      const q = priceOf(o, region, Date.parse(game.catalogVerifiedAt));
      scope.otherOffers.push({
        id,
        name: o.name,
        group: 'unverified',
        reason: '商店介绍提及本作，但适用清单未列出，未计入方案',
        url: storeUrl(o.kind, o.id, region),
        priceMinor: q.priceMinor,
        originId: d.id,
        validUntil: o.end && o.end < q.validUntil ? o.end : q.validUntil,
      });
    }
  }
  if (scope.otherOffers.some((o) => o.group === 'unverified')) {
    game.dataTrust = 'partial';
    game.evidenceGaps = [...(game.evidenceGaps ?? []), '有商品的适用作品待核实，已单列'];
    game.incompleteReason = game.evidenceGaps.join('。');
  }
}

export function buildLauncher(
  input: CollectionInput,
  works: ListedApp[],
  ownListings: ReadonlyMap<number, number[] | null> = new Map(),
  missingMainList = false,
): GameRecord {
  const { main, region, items, timestamp } = input;
  const allowed = new Set(linkedTitleIds(main, items));
  const returned = new Set(items.map((d) => d.id));
  // A failed work request can still leave a verified offer on the launcher.
  // Never substitute for an explicit non-game record or use the launcher's
  // own claims (free, modes, chapters or unrelated applications) as the work.
  const missing = new Set([...allowed].filter((id) => !works.some((w) => w.id === id)));
  const fallback: ListedApp[] = [];
  for (const id of missing) {
    if (!main.linkedGames.includes(id)) continue;
    const child = main.children.find((c) => c.id === id && c.type === 0 && c.parent === main.id);
    if (!child?.name) continue;
    const offers = main.offers.filter(
      (o) =>
        o.kind === 'sub' &&
        o.origin === main.id &&
        o.grants.length === 1 &&
        o.grants[0] === id &&
        o.price !== null &&
        o.price > 0 &&
        !o.restricted &&
        !o.recurring &&
        (!o.end || Date.parse(o.end) > timestamp) &&
        !/points|currency|点数/i.test(o.group) &&
        !['partial', 'upgrade', 'demo'].includes(classifyEditionTier(o.name, child.name, true)),
    );
    if (!offers.length) continue;
    fallback.push({
      ...child,
      offers,
      free: false,
      upcoming: false,
      description: '',
      modes: [],
      children: [],
      compatible: [],
      noteApps: [],
      linkedGames: [],
    });
  }
  const missingShared =
    missingMainList || [...input.listedIds, ...(input.linkedIds ?? [])].some((id) => !returned.has(id));
  const titles = [...works, ...fallback]
    .filter(
      (w) =>
        w.type === 0 &&
        allowed.has(w.id) &&
        (w.parent === main.id ||
          (!w.parent && items.some((d) => d.parent === main.id && d.compatible.includes(w.id)))),
    )
    .map((w) => {
      const relevant = items.filter(
        (d) => d.parent === w.id || (d.parent === main.id && d.compatible.includes(w.id)),
      );
      const native = ownListings.get(w.id);
      const title = buildStoreGame({
        main: w,
        region,
        timestamp,
        bundles: input.bundles,
        items: relevant,
        listedIds: [...new Set([...relevant.map((d) => d.id), ...(native ?? [])])],
        launcherId: main.id,
        shortDescription: w.description.slice(0, 145),
      });
      reconcileTitleNotices(title, items, region);
      // A failed shared batch has unknown compatibility. Invalidate the
      // completeness claim on each title without inventing any memberships.
      if (missing.has(w.id) || missingShared || native === null) {
        title.dataTrust = 'partial';
        title.storeScope!.retryAt = timestamp + 60_000;
        const reason = missing.has(w.id)
          ? '作品详情暂未返回，版本暂按启动器的在售清单展示，请稍后重试'
          : '部分附加内容暂未核实，请稍后重试';
        title.evidenceGaps = [...(title.evidenceGaps ?? []), reason];
        title.incompleteReason = title.evidenceGaps.join('。');
      }
      return title;
    });
  const game = buildStoreGame({
    ...input,
    main: { ...main, offers: [] },
    items: [],
    listedIds: [],
    linkedIds: [],
  });
  game.entitlements = [];
  game.offers = [];
  const scope = membershipStats(main, items, input.listedIds);
  scope.titles = titles;
  if (missing.size || missingShared || titles.some((t) => t.storeScope?.retryAt)) {
    scope.retryAt = timestamp + 60_000;
  }
  game.storeScope = scope;
  game.totalDlcCount = scope.verifiedIds.length;
  game.dataTrust = 'partial';
  game.evidenceGaps = scope.retryAt ? ['部分作品或附加内容暂未核实，请稍后重试'] : [];
  game.incompleteReason = [...game.evidenceGaps, '请先选择具体作品。启动器和游戏点数不提供单独的战役授权。'].join(
    '。',
  );
  return game;
}
