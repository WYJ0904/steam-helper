// Generic, zero-hardcoding Steam Store data parser -> GameRecord compatible with our exact solver.
// Combines ALL V1.3.1 rework strict-integrity invariants AND V1.3.2 enhancements:
//   - Single unified DLC helper (`applyDlcEntryToGraph`) shared by initial parse AND batch DLC loading.
//   - Empty `apps[]` packages NEVER grant or require base game and ALWAYS mark `dataTrust: 'partial'`.
//   - Bundles with missing/NaN price, invalid price (> base), empty app list, or unverified zero NEVER emit subtotals or win.
//   - Real standalone expansion detection using Steam `type === 'game' && !fullgameAppId` (DOOM Eternal Ancient Gods).
//   - `itemAppMeta` (from 211k local D1 catalog) distinguishes BL3 single-game Ultimate Edition (`bundle/94516`, `app_type='dlc'`)
//     from true cross-game collections (`bundle/92025`, `app_type='game'`), while conservatively flagging unknown non-DLC siblings as cross-game.
//   - Wrapper `includes` ONLY inferred on pure pass packages (never co-sale bundles, never cross-game wrappers).
//   - Provisional patches propagate `evidence.humanVerified` truthfully (never forcing `true`) and preserve uncertainty (`dataTrust: 'partial'`).
import type {
  CompleteBundleItemPrice,
  CurrencyCode,
  DataTrustLevel,
  EditionTier,
  Entitlement,
  EntitlementCategory,
  ExpansionPlayability,
  GameRecord,
  Offer,
  OfferMembership,
  PurchaseEligibilityStatus,
  StoreRegion,
} from '../types/catalog.js';
import { VERIFIED_GAME_PATCHES } from '../data/verifiedPatches.js';
import { MULTI_REGION_META } from './regions.js';

export interface RawBundleItem {
  m_nPackageID: number;
  m_rgIncludedAppIDs: number[];
  m_bPackageDiscounted?: boolean;
  m_nBasePriceInCents: number;
  m_nFinalPriceInCents: number;
  m_nFinalPriceWithBundleDiscount: number;
}

export interface RawBundleData {
  m_nDiscountPct?: string | number;
  m_bMustPurchaseAsSet?: number | boolean;
  m_rgItems?: RawBundleItem[];
}

export interface ExtractedBundleInfo {
  promoEndsAt?: string;
  id: number;
  title: string;
  description?: string;
  bundleData: RawBundleData | null;
  /** Official final bundle price in minor units extracted from Steam bundle HTML `data-price-final` */
  officialPriceMinor?: number | null;
  /** Official currency code parsed from Steam bundle HTML (e.g. CNY/USD/JPY/EUR) */
  officialCurrency?: CurrencyCode | null;
  /** AppIDs whose bundle page HTML row explicitly displays "免费" / "Free" */
  freeItemAppIds?: number[];
}

export interface ExtractedPackageInfo {
  sourceUrl?: string;
  promoEndsAt?: string;
  id: number;
  name: string;
  currency: string | null;
  priceMinor: number | null;
  initialPriceMinor: number | null;
  discountPercent: number;
  apps: Array<{ id: number; name: string }>;
  capturedAt?: string;
}

export interface ExtractedDlcInfo {
  appid: number;
  name: string;
  shortDescription?: string;
  appType?: string;
  fullgameAppId?: number | null;
  type?: string;
  parentAppId?: number | null;
  capturedAt?: string;
  isFree: boolean;
  currency: string | null;
  priceMinor: number | null;
  initialPriceMinor: number | null;
  discountPercent: number;
  packages: number[];
  referenceOnly?: boolean;
  comingSoon?: boolean;
  subscriptionOnly?: boolean;
  storyEvidence?: boolean;
  mediaExtras?: boolean;
  includedExpansionName?:string;
  declaredSeasonGrant?: boolean;
  packageMembers?: {appid:number;name:string;parentAppId:number}[];
  packageTitle?:string;
  inclusionText?: string;
  listedPackages?: number[];
  promoEndsAt?: string;
  /** True when Steam store HTML was fetched and checked for DLC bubble & prerequisite wording */
  htmlPrerequisiteChecked?: boolean;
  /** Base AppID pointed to by Steam HTML `game_area_dlc_bubble`, if present */
  dlcBubbleBaseAppId?: number | null;
  /** True when Steam store HTML body/notice declares base game is required to play */
  hasBaseGameRequirementNotice?: boolean;
  /** Matched excerpt of official base-game prerequisite notice, if any */
  baseGameRequirementText?: string;
  /** True when store HTML confirms standalone purchase/play without base-game requirement */
  standalonePurchaseVerified?: boolean;
}

export interface CatalogItemMeta {
  storyEvidence?:boolean;
  parentAppId?: number;
  name?: string;
  appType?: string;
}

const STORY_DESC_RE =
  /(main\s+story|new\s+campaigns?\b|story\s+campaign|story\s+expansion|story\s+add-on|campaign\s+add-on|campaign\s+expansion|two\s+new\s+story|four\s+story|new\s+story|story\s+missions?|episodes?\b|story\s+arcs?|expansion\s+pass|主线剧情|主線劇情|剧情扩展|劇情擴展|剧情战役|劇情戰役|战役扩展|全新资料片|全新資料片|全新故事|故事单元|故事任務|遊戲世界故事|两段冒险|新剧情|新故事|第[12一二]章|扩展包|擴展包|新区域、任务和人物|全新的主要行动|第二部\s*dlc)/i;

const COSMETIC_ONLY_RE =
  /(cosmetic\s+pack|skin\s+pack|outfit\s+pack|complete\s+cosmetic|all\s+cosmetics|hd\s*textures?|texture\s*pack|装饰包|完整装饰包|外观包|皮肤包|服装包|高清材质|材质包)/i;

const PASS_WRAPPER_RE = /(season\s*pass|expansion\s*pass|expansion\s*pack|季票|扩展包)/i;
const COSALE_PKG_RE = /(\+|\bbundle\b|\bpack\s+bundle\b|同捆|合集|组合包)/i;
// NEW-10: Also recognize Chinese 和/与/× and English " x " / " and " cross-game title separators
// (e.g. 《真人快打11》和《真人快打X》, Starship Troopers x Boltgun, Ride and Mow).
const MINI_CROSS_GAME_RE = /(\+|&|×|\s+x\s+|\s+and\s+|\btwin\s*pack\b|\bdouble\s*pack\b|\bdual\s*pack\b|双作|两部|》\s*[和与及]\s*《)/i;

/**
 * NEW-07 fix: Strict per-item DOM slicing for extracting free-labeled app IDs from Steam bundle HTML.
 * - Matches item containers regardless of attribute order (`data-ds-appid` before or after `class`).
 * - Tracks opening/closing tag depth so parsing stops at the item's own closing tag.
 * - Also enforces defensive container boundaries (including `game_area_purchase_game`) so malformed
 *   HTML can NEVER leak an adjacent purchase block's free label onto a previous paid item.
 */
export function extractBundleFreeItemAppIds(html: string): number[] {
  if (!html || typeof html !== 'string') return [];
  const freeIds = new Set<number>();

  const ITEM_CLASS_RE = /\bclass\s*=\s*(?:"[^"]*\b(?:tab_item|bundle_package_item)\b[^"]*"|'[^']*\b(?:tab_item|bundle_package_item)\b[^']*')/i;
  const APP_ID_ATTR_RE = /\bdata-ds-appid\s*=\s*(?:"(\d+(?:,\d+)*)"|'(\d+(?:,\d+)*)')/i;
  const STOP_BOUNDARY_RE =
    /(?:<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\b(?:game_area_purchase_game|game_area_purchase_game_wrapper|game_purchase_action|bundle_package_item|tab_item|page_content_ctn|bundle_base_languages|bundle_footer)\b[^"]*"|'[^']*\b(?:game_area_purchase_game|game_area_purchase_game_wrapper|game_purchase_action|bundle_package_item|tab_item|page_content_ctn|bundle_base_languages|bundle_footer)\b[^']*')|<\/(?:section|tr|li|article)\b)/i;
  const FREE_PRICE_RE = /^(?:免费|免费开玩|free|free\s*to\s*play)$/i;

  const parseAppIds = (raw: string): number[] =>
    raw
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);

  const extractOwnInnerSlice = (tagName: string, openTagEnd: number, nextLimit: number): string => {
    const hardEnd = Math.min(html.length, nextLimit, openTagEnd + 4000);
    let end = hardEnd;
    if (tagName === 'div' || tagName === 'tr' || tagName === 'li' || tagName === 'article') {
      const tagRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
      tagRe.lastIndex = openTagEnd;
      let depth = 1;
      let tm: RegExpExecArray | null;
      while ((tm = tagRe.exec(html)) !== null) {
        if (tm.index >= hardEnd) break;
        const tok = tm[0];
        if (tok.startsWith('</')) {
          depth--;
          if (depth === 0) {
            end = tm.index;
            break;
          }
        } else if (!tok.endsWith('/>')) {
          depth++;
        }
      }
    }
    let slice = html.slice(openTagEnd, end);
    const stopIdx = slice.search(STOP_BOUNDARY_RE);
    if (stopIdx >= 0) {
      slice = slice.slice(0, stopIdx);
    }
    return slice;
  };

  const hasFreePrice = (slice: string): boolean => {
    const priceMatch =
      slice.match(/class\s*=\s*(?:"[^"]*\bdiscount_final_price\b[^"]*"|'[^']*\bdiscount_final_price\b[^']*')[^>]*>([^<]+)</i) ??
      slice.match(/class\s*=\s*(?:"[^"]*\bgame_purchase_price\b[^"]*"|'[^']*\bgame_purchase_price\b[^']*')[^>]*>([^<]+)</i);
    return Boolean(priceMatch && FREE_PRICE_RE.test(priceMatch[1].trim()));
  };

  // Strategy 1: Match <div ...> containing BOTH item class and data-ds-appid in ANY attribute order.
  const markers: Array<{ start: number; openTagEnd: number; appIds: number[] }> = [];
  const openDivRe = /<div\b([^>]*)>/gi;
  for (const m of html.matchAll(openDivRe)) {
    const start = m.index ?? -1;
    if (start < 0) continue;
    const attrs = m[1];
    if (!ITEM_CLASS_RE.test(attrs)) continue;
    const appMatch = attrs.match(APP_ID_ATTR_RE);
    if (!appMatch) continue;
    const ids = parseAppIds(appMatch[1] ?? appMatch[2] ?? '');
    if (ids.length > 0) {
      markers.push({ start, openTagEnd: start + m[0].length, appIds: ids });
    }
  }

  for (let i = 0; i < markers.length; i++) {
    const cur = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].start : html.length;
    const slice = extractOwnInnerSlice('div', cur.openTagEnd, nextStart);
    if (hasFreePrice(slice)) {
      for (const id of cur.appIds) freeIds.add(id);
    }
  }

  // Fallback for compact row markup without tab_item/bundle_package_item classes
  if (markers.length === 0) {
    const attrs: Array<{ tagName: string; start: number; openTagEnd: number; appIds: number[] }> = [];
    const anyTagRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
    for (const m of html.matchAll(anyTagRe)) {
      const start = m.index ?? -1;
      if (start < 0) continue;
      const appMatch = m[2].match(APP_ID_ATTR_RE);
      if (!appMatch) continue;
      const ids = parseAppIds(appMatch[1] ?? appMatch[2] ?? '');
      if (ids.length > 0) {
        attrs.push({
          tagName: m[1].toLowerCase(),
          start,
          openTagEnd: start + m[0].length,
          appIds: ids,
        });
      }
    }
    for (let i = 0; i < attrs.length; i++) {
      const cur = attrs[i];
      const nextStart = i + 1 < attrs.length ? attrs[i + 1].start : html.length;
      const slice = extractOwnInnerSlice(cur.tagName, cur.openTagEnd, Math.min(nextStart, cur.openTagEnd + 1500));
      if (hasFreePrice(slice)) {
        for (const id of cur.appIds) freeIds.add(id);
      }
    }
  }

  return [...freeIds];
}

export function detectContainsStory(name: string, shortDescription?: string): boolean {
  const combined = `${name} ${shortDescription ?? ''}`;
  if (COSMETIC_ONLY_RE.test(name) && !STORY_DESC_RE.test(shortDescription ?? '')) {
    return false;
  }
  return STORY_DESC_RE.test(combined);
}

export function classifyEditionTier(
  name: string,
  parentAppTitle?: string,
  grantsBaseApp: boolean = true,
): EditionTier {
  const n = name.toLowerCase();
  if (/(\bdemo\b|free (?:trial|week(?:end)?)\b|trial version|play for free weekend|试玩|免费体验|免费周末|周末免费|限时畅玩|限時免費)/.test(n)) {
    return 'demo';
  }
  // Check upgrade BEFORE deluxe so "Deluxe Upgrade" / "Premium Edition Upgrade" / "豪华版升级" is 'upgrade', NOT 'deluxe'!
  if (/(upgrade\s*pack|edition\s*upgrade|\bupgrade\b|升级包|升级套件|豪华版升级|终极版升级|黄金版升级|典藏版升级|豪華版升級|終極版升級)/.test(n)) {
    return 'upgrade';
  }
  if (!grantsBaseApp) {
    if (/(season\s*pass|season\s*\d+\s*pass|expansion\s*pass|expansion\s*pack|year\s*\d+\s*pass|扩展包|季票|通行证)/.test(n)) {
      return 'expansion';
    }
    return 'dlc';
  }
  if (parentAppTitle && n.trim() === parentAppTitle.toLowerCase().trim()) return 'base';
  if (/(\b(?:part|episode|chapter)\s*(?:one|two|three|\d+)\b(?!\s*[-–]\s*\d)|starter\s*pack|intro\s*pack|prologue|第[一二三四五六七八九十\d]+(?:部分|章)|入门版|序章)/.test(n)) {
    return 'partial';
  }
  if (/(pandora|trilogy|saga|anthology|collection|legends of|twin\s*pack|double\s*pack|dual\s*pack|合集|三部曲|典藏合集|系列同捆|双作)/.test(n)) {
    return 'collection';
  }
  // BUG-11 fix: Do NOT misclassify single-game "Base + Expansion/Character/Season" packs (MHR + SUNBREAK,
  // DMC5 + Vergil, SFV + Season 5) as cross-game 'collection' solely on `' + '` title syntax!
  // True cross-game packages are promoted to 'collection' by explicit collection keywords above OR
  // by `pkg.apps` AppID / catalog `app_type === 'game'` verification in `buildDynamicGameRecord`.
  if (/(super\s*deluxe|deluxe|gold|ultimate|definitive|complete|goty|game of the year|premium|collector|year\s*\d+\s*edition|special\s*edition|apex\s*edition|enhanced\s*edition|anniversary\s*edition|royal\s*edition|legendary\s*edition|豪华|高级版|黄金|终极|决定版|年度版|完全版|\s+\+\s+|\+\s*season\s*pass|\+\s*expansion|\+\s*季票)/.test(n)) {
    return 'deluxe';
  }
  if (parentAppTitle && n.replace(/[™®:：\s-]/g, '') === parentAppTitle.toLowerCase().replace(/[™®:：\s-]/g, '')) {
    return 'base';
  }
  return 'base';
}

export function classifyDlcCategory(name: string, shortDescription?: string): EntitlementCategory {
  const n = name.toLowerCase();
  const d = (shortDescription ?? '').toLowerCase();
  if (/(season\s*pass|season\s*\d+\s*pass|expansion\s*pass|year\s*\d+\s*pass|第\s*\d+\s*年(?:季票|通行证)|季票|通行证|扩展包通行)/.test(n)) {
    return 'season_pass';
  }
  if (/(soundtrack|\bost\b|artbook|digital art|music|原声|音乐集|设定集|画册)/.test(n)) {
    return 'audio_art';
  }
  if (/starter (?:pack|bundle)/.test(n) && /credits?|points?|currency|点数|货币/.test(d))return 'consumable';
  if (/(voucher|ticket|resource|boost|currency|token|credit|shortcut\s*kit|time\s*saver|starter\s*bundle|捷径同捆|捷径装备|新手包|改造券|兑换券|补给|物资包|货币)/.test(n)) {
    return 'consumable';
  }
  // BUG-11 fix: Cosmetic / unverified Edition/Deluxe Upgrades MUST NOT be classified as season_pass
  // and auto-pushed into 'playable' goal without explicit story/season-pass evidence!
  const isEditionUpgradeName = /(edition\s*upgrade|deluxe\s*upgrade|ultimate\s*upgrade|premium\s*upgrade|豪华版升级|终极版升级|黄金版升级|豪華版升級|終極版升級)/i.test(n);
  if (isEditionUpgradeName) {
    if (STORY_DESC_RE.test(d)) return 'story';
    if (/(costume|outfit|skin|cosmetic|filter|weapon\s*skin|charm|护甲|服装|外观|皮肤|滤镜)/i.test(d) || COSMETIC_ONLY_RE.test(d)) {
      return 'cosmetic';
    }
    return 'unknown';
  }
  if (
    /(outfit|costume|skin|cosmetic|attire|suit\s*pack|charm|weapon\s*skin|hd\s*textures?|texture\s*pack|street\s*art|makeshift|trinity\s*pack|final\s*form\s*pack|butt\s*stallion|服装|外观|皮肤|饰品|配饰|装饰包|高清材质|材质包|强化模组包)/.test(n) ||
    (COSMETIC_ONLY_RE.test(d) && !STORY_DESC_RE.test(d))
  ) {
    return 'cosmetic';
  }
  if (/(\b(?:story|campaign|episode|chapter)\b|access pass\b.{1,80}\bexpansion\b|director's\s*cut|剧情|故事|第[12一二]章|战役|导演剪辑版)/.test(n) || STORY_DESC_RE.test(d)) {
    return 'story';
  }
  return 'gameplay';
}

export function getEditionTierLabel(tier?: EditionTier): string {
  switch (tier) {
    case 'demo':
      return '试玩版';
    case 'partial':
      return '部分章节版';
    case 'base':
      return '完整本体';
    case 'expansion':
      return '独立扩展包';
    case 'dlc':
      return 'DLC 单品';
    case 'upgrade':
      return '升级包';
    case 'deluxe':
      return '豪华/增强版';
    case 'collection':
      return '跨作合集';
    case 'unknown':
      return '版本待确认';
    default:
      return '';
  }
}

function decodeHtmlSimple(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractBundleEditionIdentity(title: string, description: string | undefined): string | null {
  const cleanTitle = decodeHtmlSimple((title || '').trim());
  const desc = decodeHtmlSimple((description ?? '').trim());
  const descMatch = desc.match(/^关于此捆绑包\s*《([^》]{2,40})》/) || desc.match(/^《([^》]{2,40})》(?:是|包含|内含)/);
  if (!descMatch) return null;
  const descIdentity = descMatch[1].trim();
  const isEditionIdentity =
    /(终极版|典藏版|完全版|黄金版|豪华版|年度版|决定版|ultimate|complete|definitive|edition|anthology|collection|goty)/i.test(
      descIdentity,
    );
  const normTitle = cleanTitle.toLowerCase().replace(/[™®:：\s-]/g, '');
  const normIdentity = descIdentity.toLowerCase().replace(/[™®:：\s-]/g, '');
  if (isEditionIdentity && normIdentity && normIdentity !== normTitle && !normTitle.includes(normIdentity)) {
    return descIdentity;
  }
  return null;
}

function resolveBundleDisplayTitle(title: string, description: string | undefined, itemCount: number, isDuplicateTitle: boolean): string {
  const cleanTitle = decodeHtmlSimple((title || '捆绑包').trim());
  const descIdentity = extractBundleEditionIdentity(title, description);
  if (descIdentity) {
    return `${descIdentity}（Steam 标题：${cleanTitle} · ${itemCount} 项）`;
  }
  return isDuplicateTitle ? `${cleanTitle}（${itemCount} 项）` : cleanTitle;
}

const BASE_GAME_REQUIREMENT_NOTICE_RE =
  /(?:此内容需要(?:在\s*Steam\s*上拥有)?[^。<\n]{0,60}?(?:基础游戏|游戏本篇|本体)[^。<\n]{0,30}?(?:才能游玩|才能畅玩|才能使用|才能够使用)|需要拥有另售的[^。<\n]{0,60}?(?:基础游戏|游戏本篇|本体)|this\s+content\s+requires\s+the\s+base\s+game|requires\s+the\s+base\s+game\s+[^.<\n]{0,60}?\s+on\s+steam\s+in\s+order\s+to\s+play|requires\s+base\s+game\s+to\s+play)/i;

export interface StoreHtmlPrerequisiteInfo {
  dlcBubbleBaseAppId: number | null;
  hasBaseGameRequirementNotice: boolean;
  baseGameRequirementText?: string;
  hasOwnPurchaseBox: boolean;
}

/**
 * Extracts official Steam store HTML prerequisite declarations:
 * - `game_area_dlc_bubble` base AppID link
 * - Store body / notice base-game requirement text (e.g. DOOM Eternal app/1098291)
 */
export function extractStoreHtmlPrerequisites(html: string): StoreHtmlPrerequisiteInfo {
  const bubbleMatch = html.match(/class="[^"]*game_area_dlc_bubble[^"]*"[\s\S]{0,1200}/i);
  const bubbleBaseRaw = bubbleMatch?.[0].match(/store\.steampowered\.com\/app\/(\d+)\//i)?.[1];
  const dlcBubbleBaseAppId = bubbleBaseRaw ? Number.parseInt(bubbleBaseRaw, 10) : null;

  // Strip scripts/styles and HTML tags before checking body prerequisite notices
  const plain = decodeHtmlSimple(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  );
  const reqMatch = plain.match(BASE_GAME_REQUIREMENT_NOTICE_RE);
  const hasOwnPurchaseBox = /class="[^"]*game_area_purchase_game\b/i.test(html);

  return {
    dlcBubbleBaseAppId:
      dlcBubbleBaseAppId !== null && Number.isInteger(dlcBubbleBaseAppId) && dlcBubbleBaseAppId > 0
        ? dlcBubbleBaseAppId
        : null,
    hasBaseGameRequirementNotice: Boolean(reqMatch || dlcBubbleBaseAppId !== null),
    baseGameRequirementText: reqMatch?.[0]?.trim().slice(0, 140),
    hasOwnPurchaseBox,
  };
}

/**
 * Strictly determines whether an expansion listed under `parentAppId`'s DLC array is
 * VERIFIED standalone playable without owning the base game.
 *
 * NEVER infers standalone solely from `type === 'game' && !fullgameAppId`!
 * (Official Steam example: DOOM Eternal app/1098291 has `type=game` and `fullgame=null`,
 * yet its store page explicitly states "此内容需要《DOOM Eternal》基础游戏才能游玩。".)
 */
export function isStandaloneDlc(dlc: ExtractedDlcInfo, parentAppId: number): boolean {
  const effectiveType = (dlc.appType ?? dlc.type ?? '').toLowerCase();
  const effectiveFullgame = dlc.fullgameAppId !== undefined ? dlc.fullgameAppId : dlc.parentAppId;
  if (dlc.appid === parentAppId || effectiveType !== 'game' || Boolean(effectiveFullgame)) {
    return false;
  }
  if (dlc.dlcBubbleBaseAppId !== null && dlc.dlcBubbleBaseAppId !== undefined) {
    return false;
  }
  if (dlc.hasBaseGameRequirementNotice === true) {
    return false;
  }
  if (dlc.shortDescription && BASE_GAME_REQUIREMENT_NOTICE_RE.test(dlc.shortDescription)) {
    return false;
  }
  // Must have explicit HTML prerequisite verification (and not explicitly marked non-standalone)
  return dlc.htmlPrerequisiteChecked === true && dlc.standalonePurchaseVerified !== false;
}

function isSameGameByTitle(candidateName: string, baseTitle: string): boolean {
  const normBase = baseTitle.toLowerCase().replace(/[™®:：\s-]/g, '');
  const normCand = candidateName.toLowerCase().replace(/[™®:：\s-]/g, '');
  if (!normBase || normBase.length < 4) return false;
  return normCand.startsWith(normBase) || normCand.includes(normBase);
}

/**
 * Propagates `containsStory = true` upward to any non-cross-game `season_pass` wrapper
 * whose verified `includes[]` contains a newly classified story DLC.
 */
function propagateStoryToWrappers(entMap: Map<string, Entitlement>, changedEntId: string): void {
  const changed = entMap.get(changedEntId);
  if (!changed || changed.category !== 'story') return;
  for (const ent of entMap.values()) {
    if (ent.isCrossGame) continue;
    if (ent.category === 'season_pass' && ent.includes?.includes(changedEntId)) {
      ent.containsStory = true;
    }
  }
}

function isValidPositiveIntId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;
}

function normalizeIsoTimestamp(raw: string | undefined, fallbackIso: string, contextLabel: string): string {
  const candidate = raw !== undefined ? raw : fallbackIso;
  const ms = Date.parse(candidate);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ${contextLabel} timestamp: ${String(candidate)}`);
  }
  return new Date(ms).toISOString();
}

type DlcOwnershipResult =
  | { kind: 'standalone_verified' }
  | { kind: 'expansion_requires_base'; noticeText?: string }
  | { kind: 'expansion_unverified' }
  | { kind: 'verified_dlc' }
  | { kind: 'conflict_wrong_parent'; actualParent: number }
  | { kind: 'conflict_not_dlc'; actualType: string }
  | { kind: 'unverified_parent' };

function evaluateDlcOwnership(dlc: ExtractedDlcInfo, gameAppId: number): DlcOwnershipResult {
  const rawType = dlc.appType ?? dlc.type;
  const effectiveType = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
  const hasExplicitType = effectiveType.length > 0;
  const effectiveParent = dlc.fullgameAppId !== undefined ? dlc.fullgameAppId : dlc.parentAppId;
  const hasExplicitParent = isValidPositiveIntId(effectiveParent);

  // Parent-listed game-typed expansion (`type === 'game'` with NO explicit `fullgame` parent):
  // Evaluate across 3 dimensions using official HTML prerequisite checks rather than blindly assuming standalone!
  if (dlc.appid !== gameAppId && effectiveType === 'game' && !hasExplicitParent) {
    if (
      (dlc.dlcBubbleBaseAppId !== null && dlc.dlcBubbleBaseAppId !== undefined && dlc.dlcBubbleBaseAppId !== gameAppId)
    ) {
      return { kind: 'conflict_wrong_parent', actualParent: dlc.dlcBubbleBaseAppId };
    }
    if (
      dlc.dlcBubbleBaseAppId === gameAppId ||
      dlc.hasBaseGameRequirementNotice === true ||
      Boolean(dlc.shortDescription && BASE_GAME_REQUIREMENT_NOTICE_RE.test(dlc.shortDescription))
    ) {
      return { kind: 'expansion_requires_base', noticeText: dlc.baseGameRequirementText };
    }
    if (dlc.htmlPrerequisiteChecked === true && dlc.standalonePurchaseVerified !== false) {
      return { kind: 'standalone_verified' };
    }
    return { kind: 'expansion_unverified' };
  }

  if (hasExplicitType && effectiveType !== 'dlc') {
    return { kind: 'conflict_not_dlc', actualType: effectiveType };
  }
  if (hasExplicitParent && effectiveParent !== gameAppId) {
    return { kind: 'conflict_wrong_parent', actualParent: effectiveParent };
  }
  // Explicit null parent means Steam API explicitly returned no parent -> unverified
  if (dlc.fullgameAppId === null || dlc.parentAppId === null) {
    return { kind: 'unverified_parent' };
  }
  if (!hasExplicitType || !hasExplicitParent) {
    // Legacy snapshot omitting both/either field: caller decides whether to keep unverified warning
    return { kind: 'unverified_parent' };
  }
  return { kind: 'verified_dlc' };
}

function isConflictSourceLabel(label?: string): boolean {
  return Boolean(label && label.includes('归属冲突'));
}

function isUnverifiedOwnershipLabel(label?: string): boolean {
  return Boolean(label && (label.includes('归属冲突') || label.includes('归属待核验')));
}

function revokeConflictingOwnershipInGraph(
  entId: string,
  actualParent: number | undefined,
  conflictLabel: string,
  entMap: Map<string, Entitlement>,
  offers: Offer[],
): void {
  const prev = entMap.get(entId);
  if (prev) {
    entMap.set(entId, {
      ...prev,
      category: 'unknown',
      containsStory: undefined,
      isCrossGame: true,
      parentAppId: actualParent,
      isIncomplete: true,
      evidence: {
        ...prev.evidence,
        sourceLabel: conflictLabel,
        humanVerified: false,
      },
    });
  }
  for (const offer of offers) {
    if (offer.entityKind !== 'sub') continue;
    if (!offer.grants.some((g) => g.entitlementId === entId)) continue;
    offer.editionTier = 'collection';
    offer.isEditionPreset = false;
    offer.contentsIncomplete = true;
  }
  for (const [wid, wrapper] of entMap.entries()) {
    if (!wrapper.includes?.includes(entId)) continue;
    const nextIncludes = wrapper.includes.filter((cid) => cid !== entId);
    const hasRemainingStory = nextIncludes.some((cid) => {
      const child = entMap.get(cid);
      return Boolean(child && !child.isCrossGame && child.category === 'story');
    });
    entMap.set(wid, {
      ...wrapper,
      includes: nextIncludes.length > 0 ? nextIncludes : undefined,
      containsStory: hasRemainingStory ? true : undefined,
      isIncomplete: true,
    });
  }
}

function isStandaloneExpansionOffer(
  grantIds: string[],
  entMap: Map<string, Entitlement>,
  dlcById?: Map<number, ExtractedDlcInfo>,
  gameAppId?: number,
): boolean {
  if (grantIds.length === 0) return false;
  // EVERY single granted entitlement MUST be explicitly verified standalone!
  // Mixed packages containing any base-requiring DLC (e.g. DOOM sub/370432 containing
  // app/1098291 "需要基础游戏" and app/4764470 cosmetic DLC bubble) MUST NOT be marked base-free!
  for (const eid of grantIds) {
    const ent = entMap.get(eid);
    const maybeId = eid.startsWith('app/') ? Number(eid.slice(4)) : NaN;
    const di = Number.isInteger(maybeId) && dlcById ? dlcById.get(maybeId) : undefined;
    const itemVerifiedStandalone =
      Boolean(di && gameAppId !== undefined && isStandaloneDlc(di, gameAppId)) ||
      ent?.playability === 'standalone';
    if (!itemVerifiedStandalone) {
      return false;
    }
  }
  return true;
}

function summarizePackagePlayability(
  grantIds: string[],
  grantsBaseApp: boolean,
  entMap: Map<string, Entitlement>,
  dlcById?: Map<number, ExtractedDlcInfo>,
  gameAppId?: number,
): {
  playability: ExpansionPlayability | undefined;
  grantsBaseCampaign: boolean | undefined;
  purchaseEligibility: PurchaseEligibilityStatus | undefined;
} {
  if (grantsBaseApp) {
    return { playability: undefined, grantsBaseCampaign: true, purchaseEligibility: 'verified_none' };
  }
  if (grantIds.length === 0) {
    return { playability: 'unverified', grantsBaseCampaign: false, purchaseEligibility: 'unverified' };
  }
  let anyRequiresBase = false;
  let anyUnverified = false;
  let allStandalone = true;
  for (const eid of grantIds) {
    const ent = entMap.get(eid);
    const maybeId = eid.startsWith('app/') ? Number(eid.slice(4)) : NaN;
    const di = Number.isInteger(maybeId) && dlcById ? dlcById.get(maybeId) : undefined;
    const isStandalone =
      Boolean(di && gameAppId !== undefined && isStandaloneDlc(di, gameAppId)) ||
      ent?.playability === 'standalone';
    if (isStandalone) continue;
    allStandalone = false;
    if (ent?.playability === 'unverified' || ent?.purchaseEligibility === 'unverified') {
      anyUnverified = true;
    } else {
      anyRequiresBase = true;
    }
  }
  if (allStandalone) {
    return { playability: 'standalone', grantsBaseCampaign: false, purchaseEligibility: 'verified_none' };
  }
  if (anyRequiresBase) {
    return { playability: 'requires_base', grantsBaseCampaign: false, purchaseEligibility: 'verified_required' };
  }
  if (anyUnverified) {
    return { playability: 'unverified', grantsBaseCampaign: false, purchaseEligibility: 'unverified' };
  }
  return { playability: 'requires_base', grantsBaseCampaign: false, purchaseEligibility: 'verified_required' };
}

function editionCode(title: string) {
  if (/高级版|\bpremium edition\b/i.test(title)) return 'premium';
  if (/黄金版|\bgold edition\b/i.test(title)) return 'gold';
  if (/终极版|\bultimate edition\b/i.test(title)) return 'ultimate';
  if (/完全版|\bcomplete edition\b/i.test(title)) return 'complete';
  if (/豪华版|\bdeluxe edition\b/i.test(title)) return 'deluxe';
  return '';
}

// Only take affirmative inclusion statements from their own edition section.
// Unscoped mentions and marketing links are not membership evidence.
export function extractPassEditions(raw: unknown) {
  if (typeof raw !== 'string') return [];
  const keys = new Set<string>();
  for (const part of raw
    .slice(0, 48000)
    .split(/<h1\b[^>]*>/i)
    .slice(1, 16)) {
    const [heading, html] = part.split(/<\/h1>/i);
    const code = editionCode(heading);
    if (!code || !html) continue;
    const text = html
      .slice(0, 3500)
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    if (/不(?:含|包)|另购|另售|does not|not included|sold separately|excludes/i.test(text)) continue;
    if (/(?:包含|包括|内含)[^。！？]{0,95}季票|\bincludes?\b[^.!?]{0,110}\bseason pass\b/i.test(text))
      keys.add(code);
  }
  return [...keys];
}

export type NamedExpansion = { edition: string; name: string };

export function extractExpansionEditions(raw: unknown): NamedExpansion[] {
  if (typeof raw !== 'string') return [];
  const results: NamedExpansion[] = [];
  for (const part of raw
    .slice(0, 48000)
    .split(/<h1\b[^>]*>/i)
    .slice(1, 16)) {
    const [heading, body] = part.split(/<\/h1>/i);
    const edition = editionCode(heading);
    if (!edition || !body) continue;
    const text = body
      .slice(0, 3600)
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !/包括|包含|内含|\bincludes?\b/i.test(text) ||
      /不(?:含|包)|另购|另售|does not|not included|sold separately|excludes/i.test(text)
    )
      continue;
    for (const line of text.split(/\s+[-–]\s*/u).slice(1, 18)) {
      const name =
        line.match(/^《([^》]{2,100})》(?:大型)?扩展包/)?.[1] ??
        line.match(/^(.{3,90}?)\s+(?:major\s+)?expansion(?:\b|$)/i)?.[1];
      if (name && !/season pass|季票|subscription|[<>]/i.test(name)) results.push({ edition, name });
    }
  }
  return results.slice(0, 24);
}

export function storyEvidence(text: unknown) {
  if (typeof text !== 'string') return false;
  const plain = text
    .slice(0, 5000)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  if (
    /(?:另一段|未曾|全新|主线|延续|未能诉说的).{0,12}故事|本篇.{0,14}(?:描绘|讲述)|(?:事件|冒险|故事)的结局|披露.{0,30}(?:黑暗史|过往)|体验.{0,10}事情的经过|揭开.{0,30}故事/.test(
      plain,
    )
  )
    return true;
  return /\b(?:additional episode|additional installment|ultimate fate|experience the events|further secrets|new (?:faction )?quests?|new storyline|story continues|story missions?|campaign add-on|full campaign|new narrative content|embark on a new adventure|(?:continue|complete) (?:\w+ ){1,4}saga|bonus quest)\b|(?:investigate|unravel|uncover)\b.{0,65}\b(?:mystery|secrets?|curse)|\b(?:expansion|extension)\b.{0,150}\b(?:quest|journey|mission|campaign)\b/i.test(
    plain,
  );
}

const cleanTitle = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^the\s+/i, '')
    .replace(/[^\p{L}\d]+/gu, '');

export function declaredSeasonGrant(text: unknown, fullName: unknown) {
  if (typeof text !== 'string' || typeof fullName !== 'string' || cleanTitle(fullName).length < 4) return false;
  const clause = text
    .slice(0, 1200)
    .replace(/<[^>]+>/g, ' ')
    .match(/(?:^|[.,;!]\s*)\s*included (?:in|with) (?:the )?([^.,;!\n]{1,110})\s+season pass\b/i);
  return !!clause && cleanTitle(clause[1]) === cleanTitle(fullName);
}

export function isContentWrapper(name: string) {
  return (
    classifyDlcCategory(name) === 'season_pass' ||
    /(?:deluxe|bonus)\s+(?:extras|content|pack)|豪华版附加内容/i.test(name)
  );
}

// Match only affirmative inclusion lists to unique same-parent DLC.
function applyPassLists(entMap: Map<string, Entitlement>, dlcs: ExtractedDlcInfo[], parent: number) {
  const norm = (s: string) =>
    s
      .replace(/^the\s+/i, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, '');
  for (const pass of dlcs) {
    const entitlement = entMap.get('app/' + pass.appid);
    if (
      !pass.inclusionText ||
      !entitlement ||
      !isContentWrapper(pass.name) ||
      entitlement.isCrossGame ||
      (pass.fullgameAppId ?? pass.parentAppId) !== parent
    )
      continue;
    const html = pass.inclusionText.slice(0, 12000).replace(/(?:<br\s*\/?>\s*){2,}/gi, '<br>');
    const list = html.match(
      /(?:(?:season|expansion)\s+pass(?:\s+\d+)?|(?:deluxe|bonus)\s+(?:bonus\s+)?content\s+pack)\s+(?:includes|contains)\s*:(?:\s|<\/?[^>]{1,100}>){0,8}?<ul\b[^>]*>([\s\S]{0,5000}?)<\/ul>/i,
    )?.[1];
    const bullets = html.match(
      /(?:(?:season|expansion)\s+pass(?:,\s+which)?\s+includes(?:\s+([^:<]{1,115}))?|^\s*includes|^year\s+\d+\s+season pass[^:]{1,170}dlcs to be released[^:]{0,80}):\s*((?:<br\s*\/?>(?:\s|&nbsp;)*[-–•]\s*[^<]{1,600}){1,24})/i,
    );
    const paragraphs = html.match(
      /season pass (?:secures|gives) you access to [^:<]{1,110}:<\/p>((?:\s*<p\b[^>]*>[^<]{0,400}<\/p>){1,24})/i,
    );
    const numbered = html.match(
      /includes (?:the )?\d{1,2} (?:official )?expansions:\s*<\/p>((?:\s*<p\b[^>]*>\s*[•–-][^<]{1,500}<\/p>){1,24})/i,
    )?.[1];
    const labeled = numbered ? [...numbered.matchAll(/[•–-]\s*([^:<]{2,100}):([^<]*)<\/p>/gi)] : [];
    const explicitRows = labeled.map((m) => m[1]);
    const narrativeTitles = new Set(labeled.filter((m) => storyEvidence(m[2])).map((m) => norm(m[1])));
    const headings = pass.inclusionText
      .slice(0, 12000)
      .split(
        /season pass (?:featuring [^:<>]{1,130}:|and get access to the following (?:additional )?content[.:])/i,
      )[1]
      ?.split(/(?:<br\s*\/?>\s*){2,}/i)
      .map((section) => section.split(/<br\s*\/?>/i)[0].trim())
      .filter(
        (section) => section.length >= 5 && section.length < 110 && !/[!?]|\.$|^note:|^warning:/i.test(section),
      );
    const entries = explicitRows.length
      ? explicitRows
      : headings?.length
        ? headings
        : list
          ? [...list.matchAll(/<li\b[^>]*>([\s\S]{1,600}?)<\/li>/gi)].map((x) => x[1])
          : paragraphs
            ? [...paragraphs[1].matchAll(/<p\b[^>]*>([^<]+)<\/p>/gi)].map((x) => x[1])
            : (bullets?.[2]
                .split(/<br\s*\/?>/i)
                .map((x) => x.trim().replace(/^[-–•]\s*/, ''))
                .filter(Boolean) ?? []);
    if (!entries.length) continue;
    const normalized: { key: string; story: boolean }[] = [];
    for (const row of entries) {
      const plain = row
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(?:rsquo|apos|#39);/gi, "'")
        .replace(/&amp;/gi, '&')
        .trim();
      if (/\b(?:not|exclude[ds]?|sold separately|except)\b/i.test(plain)) continue;
      const title = norm(
        plain
          .replace(/\s+(?:campaign|content|story)\s+add[- ]on\b.*$/i, '')
          .replace(/\s*\(Q[1-4]\s+\d{4}\)$/i, '')
          .replace(/^(.+?)\s+expansion:\s+.+$/i, '$1')
          .replace(/^([^:]+):(.+)$/, (full, prefix) => (bullets?.[1] ? prefix : full)),
      );
      if (title.length < 5) continue;
      const story =
        /\b(?:campaign|story)\b/i.test(plain + ' ' + (bullets?.[1] ?? '')) ||
        narrativeTitles.has(title) ||
        Boolean(paragraphs && /expansion:\s|mission pack/i.test(plain));
      normalized.push({ key: title, story });
    }
    if (normalized.length)
      entitlement.inclusionList = { entries: normalized.slice(0, 32), resolved: [], count: entries.length };
  }
  const candidates = [...entMap.values()].filter(
    (e) =>
      e.parentAppId === parent &&
      !e.isCrossGame &&
      e.category !== 'season_pass' &&
      e.category !== 'unknown' &&
      e.category !== 'base' &&
      !isUnverifiedOwnershipLabel(e.evidence.sourceLabel),
  );
  for (const ent of entMap.values()) {
    const source = ent.inclusionList;
    if (!source || ent.isCrossGame || ent.parentAppId !== parent) continue;
    const series = norm(ent.nameEn.replace(/\s*(?:season|expansion)\s+pass.*$/i, ''));
    const fixed = (ent.includes ?? []).filter((x) => !source.resolved.includes(x));
    const found = new Set<string>();
    for (const { key, story } of source.entries) {
      const matches = candidates.filter(
        (c) =>
          c.id !== ent.id &&
          !c.inclusionList &&
          [c.nameZh, c.nameEn].some(
            (name) =>
              norm(name) === key ||
              (series.length >= 5 && norm(name) === series + key) ||
              norm(name.replace(/^.*?(?:[:：]|\s+[-–—])\s*/, '')) === key,
          ),
      );
      if (matches.length !== 1) continue;
      const child = matches[0];
      found.add(child.id);
      if (story && child.category === 'gameplay') child.category = 'story';
    }
    ent.inclusionList = { ...source, resolved: [...found].filter((x) => !fixed.includes(x)) };
    const combined = [...new Set([...fixed, ...found])];
    ent.includes = combined.length ? combined : undefined;
    if (combined.some((id) => entMap.get(id)?.category === 'story')) ent.containsStory = true;
    if (found.size) {
      ent.evidence = {
        ...ent.evidence,
        sourceUrl: 'https://store.steampowered.com/app/' + ent.appId + '/?l=english',
        sourceLabel: 'Steam 商品包含清单（自动核对）',
        humanVerified: false,
      };
    }
  }
}

function applyDlcEntryToGraph(params: {
  dlc: ExtractedDlcInfo;
  gameAppId: number;
  baseEntitlementId: string;
  region: StoreRegion;
  currency: CurrencyCode;
  nowIso: string;
  validUntil: string;
  sourceLabel: string;
  entMap: Map<string, Entitlement>;
  offers: Offer[];
  offerIds: Set<string>;
}): void {
  const {
    dlc,
    gameAppId,
    baseEntitlementId,
    region,
    currency,
    nowIso,
    validUntil,
    sourceLabel,
    entMap,
    offers,
    offerIds,
  } = params;

  const itemIso = dlc.capturedAt
    ? normalizeIsoTimestamp(dlc.capturedAt, nowIso, 'DLC capturedAt')
    : nowIso;
  const itemValidUntil = dlc.capturedAt
    ? new Date(Date.parse(itemIso) + 6 * 3600 * 1000).toISOString()
    : validUntil;

  const entId = `app/${dlc.appid}`;
  const ownership = evaluateDlcOwnership(dlc, gameAppId);

  if (ownership.kind === 'conflict_wrong_parent' || ownership.kind === 'conflict_not_dlc') {
    const conflictLabel =
      ownership.kind === 'conflict_wrong_parent'
        ? 'Steam DLC 归属冲突（错父）'
        : 'Steam DLC 归属冲突（非 DLC）';
    const actualParent =
      ownership.kind === 'conflict_wrong_parent' ? ownership.actualParent : undefined;
    if (!entMap.has(entId)) {
      entMap.set(entId, {
        id: entId,
        appId: dlc.appid,
        nameZh: dlc.name,
        nameEn: dlc.name,
        category: 'unknown',
        isCrossGame: true,
        parentAppId: actualParent,
        isIncomplete: true,
        shortDesc:
          ownership.kind === 'conflict_wrong_parent'
            ? `归属冲突：Steam 返回父游戏 AppID ${ownership.actualParent}，与当前游戏 ${gameAppId} 不符。`
            : `归属冲突：Steam 返回类型为 ${ownership.actualType}，并非 DLC。`,
        evidence: {
          sourceUrl: `https://store.steampowered.com/app/${dlc.appid}/?l=schinese`,
          sourceLabel: conflictLabel,
          region,
          verifiedAt: itemIso,
          humanVerified: false,
        },
      });
    }
    revokeConflictingOwnershipInGraph(entId, actualParent, conflictLabel, entMap, offers);
    return;
  }

  // Explicitly missing parent (`null`) or `type: 'dlc'` with absent parent field: do NOT treat as verified purchasable DLC
  const hasExplicitTypeField = Boolean((dlc.appType ?? dlc.type ?? '').trim());
  const explicitlyMissingParent = dlc.fullgameAppId === null || dlc.parentAppId === null;
  if (ownership.kind === 'unverified_parent' && (explicitlyMissingParent || hasExplicitTypeField)) {
    const prev = entMap.get(entId);
    if (!prev) {
      entMap.set(entId, {
        id: entId,
        appId: dlc.appid,
        nameZh: dlc.name,
        nameEn: dlc.name,
        category: 'unknown',
        isIncomplete: true,
        shortDesc: 'Steam 返回缺少父游戏归属字段，暂待核验。',
        evidence: {
          sourceUrl: `https://store.steampowered.com/app/${dlc.appid}/?l=schinese`,
          sourceLabel: 'Steam DLC 归属待核验',
          region,
          verifiedAt: itemIso,
          humanVerified: false,
        },
      });
    } else if (!isConflictSourceLabel(prev.evidence.sourceLabel)) {
      entMap.set(entId, {
        ...prev,
        isIncomplete: true,
        evidence: {
          ...prev.evidence,
          sourceLabel: 'Steam DLC 归属待核验',
          verifiedAt: itemIso,
          humanVerified: false,
        },
      });
    }
    return;
  }

  const inferred = classifyDlcCategory(dlc.name, dlc.shortDescription);
  const narrative=dlc.storyEvidence || storyEvidence(dlc.shortDescription);
  const cat = dlc.mediaExtras ? 'audio_art' : narrative && inferred==='gameplay'?'story':inferred;
  const containsStory =
    cat === 'season_pass' && (dlc.storyEvidence || detectContainsStory(dlc.name, dlc.shortDescription));
  const standalone = ownership.kind === 'standalone_verified';
  const expansionRequiresBase = ownership.kind === 'expansion_requires_base';
  const expansionUnverified = ownership.kind === 'expansion_unverified';
  const playability: ExpansionPlayability = standalone
    ? 'standalone'
    : expansionUnverified
      ? 'unverified'
      : 'requires_base';
  const purchaseEligibility: PurchaseEligibilityStatus = standalone
    ? 'verified_none'
    : expansionUnverified
      ? 'unverified'
      : 'verified_required';
  const grantsBaseCampaign = false;
  const shortDesc = dlc.shortDescription ? dlc.shortDescription.slice(0, 140) : undefined;
  const playabilityNote = standalone
    ? '可独立游玩该章节（不含主游戏本体战役）'
    : expansionRequiresBase
      ? 'Steam 商店页声明需要主游戏本体才能游玩'
      : expansionUnverified
        ? '独立游玩与购买前置待核实（请以 Steam 商店页与结算页为准）'
        : undefined;
  const mergedDesc = [playabilityNote, shortDesc].filter(Boolean).join(' · ') || undefined;

  if (!entMap.has(entId)) {
    entMap.set(entId, {
      id: entId,
      appId: dlc.appid,
      nameZh: dlc.name,
      nameEn: dlc.name,
      category: cat,
      containsStory: containsStory || undefined,
      shortDesc: mergedDesc,
      isFree: dlc.isFree,
      parentAppId: standalone ? undefined : gameAppId,
      playability,
      grantsBaseCampaign,
      purchaseEligibility,
      isIncomplete: expansionUnverified || undefined,
      evidence: {
        sourceUrl: `https://store.steampowered.com/app/${dlc.appid}/?l=schinese`,
        sourceLabel,
        region,
        verifiedAt: itemIso,
        humanVerified: false,
      },
    });
  } else {
    const prev = entMap.get(entId)!;
    const isPlaceholder =
      prev.nameZh.startsWith('Steam 商品 ') ||
      prev.nameZh.startsWith('DLC ') ||
      prev.category === 'unknown';
    entMap.set(entId, {
      ...prev,
      nameZh: isPlaceholder ? dlc.name : prev.nameZh,
      nameEn: isPlaceholder ? dlc.name : prev.nameEn,
      category: isPlaceholder || cat !== 'gameplay' ? cat : prev.category,
      containsStory: containsStory || prev.containsStory || undefined,
      shortDesc: mergedDesc ?? prev.shortDesc,
      isFree: dlc.isFree || prev.isFree,
      parentAppId: standalone ? undefined : prev.parentAppId ?? gameAppId,
      playability,
      grantsBaseCampaign,
      purchaseEligibility,
      isIncomplete: expansionUnverified ? true : prev.isIncomplete,
    });
  }

  const itemEnt = entMap.get(entId)!;
  const subscription = dlc.subscriptionOnly || /\bsubscription\b|订阅|訂閱/i.test(dlc.name);
  const future =
    dlc.comingSoon &&
    (dlc.referenceOnly || !dlc.priceMinor) &&
    !offers.some(
      (o) =>
        o.prices[region]?.purchasable &&
        o.prices[region]?.priceMinor &&
        o.grants.some((g) => g.entitlementId === entId),
    );
  if (subscription || future) {
    itemEnt.category = 'unknown';
    itemEnt.isFree = false;
    itemEnt.containsStory = false;
    itemEnt.isIncomplete = true;
    itemEnt.shortDesc = subscription ? '订阅服务，不计入永久购买。' : '尚未发售，没有可核实的预购价。';
    return;
  }

  // Upgrade any non-cross-game Season Pass wrapper whose includes[] contains this DLC
  propagateStoryToWrappers(entMap, entId);

  // Re-evaluate existing non-base offers' 3-dimension playability & eligibility when DLC details arrive!
  for (const o of offers) {
    const gIds = o.grants.map((g) => g.entitlementId);
    if (gIds.includes(baseEntitlementId)) continue;
    const summary = summarizePackagePlayability(gIds, false, entMap);
    o.playability = summary.playability;
    o.grantsBaseCampaign = summary.grantsBaseCampaign;
    o.purchaseEligibility = summary.purchaseEligibility;
    if (standalone && o.requires.includes(baseEntitlementId) && isStandaloneExpansionOffer(gIds, entMap)) {
      o.requires = o.requires.filter((r) => r !== baseEntitlementId);
      if (o.editionTier === 'dlc') o.editionTier = 'expansion';
    }
  }

  // The app's reference price is not a quote for the first package in a list.
  const packageIds = [...new Set((dlc.packages ?? []).filter(isValidPositiveIntId))];
  const validPkgId = !dlc.isFree && packageIds.length === 1 ? packageIds[0] : undefined;
  const related = (dlc.packageMembers ?? []).filter(
    (m) =>
      m.appid !== dlc.appid &&
      m.parentAppId === gameAppId &&
      m.appid !== gameAppId &&
      !entMap.get('app/' + m.appid)?.isCrossGame,
  );
  if (related.length !== (dlc.packageMembers?.length ?? 0)) return;
  const members = related.map((m) => 'app/' + m.appid);
  if (validPkgId && related.length && related.length === dlc.packageMembers?.length) {
    for (const child of related) {
      const id = 'app/' + child.appid;
      if (!entMap.has(id))
        entMap.set(id, {
          id,
          appId: child.appid,
          parentAppId: gameAppId,
          nameZh: child.name,
          nameEn: child.name,
          category: classifyDlcCategory(child.name),
          evidence: {
            sourceLabel: 'Steam 程序包授权',
            sourceUrl: 'https://store.steampowered.com/sub/' + validPkgId + '/',
            region,
            verifiedAt: itemIso,
            humanVerified: false,
          },
        });
    }
    if (itemEnt.category === 'season_pass' || /\bseason\s+\d+\b/i.test(dlc.name)) {
      itemEnt.category = 'season_pass';
      itemEnt.includes = [...new Set([...(itemEnt.includes ?? []), ...members])];
      if (members.some((id) => entMap.get(id)?.category === 'story')) itemEnt.containsStory = true;
    }
  }
  const offerId = validPkgId ? `sub/${validPkgId}` : `app/dlc-${dlc.appid}`;
  if (offerIds.has(offerId)) return;

  const alreadyCoveredSingle = offers.some(
    (o) =>
      o.entityKind === 'sub' &&
      o.grants.length === 1 &&
      o.grants[0].entitlementId === entId,
  );
  if (alreadyCoveredSingle && !validPkgId && !dlc.isFree) return;

  offerIds.add(offerId);
  const validPrice =
    dlc.isFree ||
    (!dlc.referenceOnly && packageIds.length <= 1 && dlc.currency === currency &&
      typeof dlc.priceMinor === 'number' &&
      Number.isSafeInteger(dlc.priceMinor) &&
      dlc.priceMinor > 0);

  offers.push({
    id: offerId,
    entityKind: validPkgId ? 'sub' : 'app',
    steamId: validPkgId ?? dlc.appid,
    nameZh: dlc.packageTitle??dlc.name,
    nameEn: dlc.packageTitle??dlc.name,
    offerKind: 'fixed',
    editionTier: standalone ? 'expansion' : 'dlc',
    playability,
    grantsBaseCampaign,
    purchaseEligibility,
    grants: [entId,...members].map(entitlementId=>({
      entitlementId,
      evidence:{
        sourceUrl:'https://store.steampowered.com/app/'+dlc.appid+'/?l=schinese',
        sourceLabel,region,verifiedAt:itemIso,humanVerified:false,
      },
    })),
    requires: standalone ? [] : [baseEntitlementId],
    storeUrl: `https://store.steampowered.com/app/${dlc.appid}/?l=schinese`,
    purchaseNote: standalone
      ? 'Steam 官方商店页核验：可独立游玩该章节（不含主游戏本体战役），无需先购主游戏本体。'
      : expansionRequiresBase
        ? 'Steam 官方商店页声明需要主游戏本体才能游玩。'
        : expansionUnverified
          ? 'Steam 公开接口未标明独立游玩或前置资格，保守按需本体处理，请以 Steam 结算页为准。'
          : undefined,
    prices: {
      [region]: {
        region,
        currency,
        priceMinor: dlc.isFree ? 0 : validPrice ? dlc.priceMinor! : null,
        initialPriceMinor: dlc.initialPriceMinor,
        discountPercent: dlc.discountPercent,
        sourceUrl: `https://store.steampowered.com/app/${dlc.appid}/?cc=${MULTI_REGION_META[region].cc}&l=schinese`,
        sourceLabel: `Steam 商店 ${region}（实时）`,
        fetchedAt: itemIso,
        promoEndsAt: dlc.promoEndsAt,
        validUntil: itemValidUntil,
        purchasable: true,
        conditionNote: validPrice ? undefined : '当前未取到单独价格，可能仅随套装出售、尚未发售或已下架。',
      },
    },
  });
}

export function recomputeDataTrust(game: GameRecord, region: StoreRegion): {
  dataTrust: DataTrustLevel;
  unknownContents: string[];
  incompleteReason?: string;
} {
  const unknownContents: string[] = [];
  const reasons: string[] = [...(game.evidenceGaps ?? [])];

  for (const offer of game.offers) {
    if (offer.contentsIncomplete) {
      unknownContents.push(`${offer.nameZh}（${offer.id}）`);
    } else if (offer.grants.some((g) => g.evidence.sourceLabel.includes('待人工核验'))) {
      unknownContents.push(`${offer.nameZh}（${offer.id} · 待人工复核）`);
    } else if (
      offer.entityKind === 'bundle' &&
      offer.prices[region]?.priceMinor === null &&
      offer.prices[region]?.conditionNote?.includes('未使用小计')
    ) {
      unknownContents.push(`${offer.nameZh}（${offer.id} · 捆绑包定价不完整，请以 Steam 结算页为准）`);
    }
  }
  if (unknownContents.length > 0) {
    reasons.push(`存在 ${unknownContents.length} 个版本的包含内容未能从 Steam 公开接口完整核实`);
  }

  const conflictEnts: string[] = [];
  const unverifiedOwnEnts: string[] = [];
  const unverifiedPrereqEnts: string[] = [];
  for (const ent of game.entitlements) {
    if (ent.category==='unknown' && ent.isIncomplete && ent.shortDesc?.startsWith('尚未发售')) {
      reasons.push('未发售且没有预购价的内容未计入');
      unknownContents.push(ent.nameZh);
    } else if ((ent.includes?.length && ent.isIncomplete) ||
      (ent.inclusionList && ent.inclusionList.resolved.length < ent.inclusionList.count)) {
      reasons.push('部分套装或季票内容尚未全部核对');
      unknownContents.push(ent.nameZh);
    } else if (isConflictSourceLabel(ent.evidence.sourceLabel)) {
      conflictEnts.push(ent.nameZh);
      unknownContents.push(`${ent.nameZh}（${ent.id} · ${ent.evidence.sourceLabel}）`);
    } else if (isUnverifiedOwnershipLabel(ent.evidence.sourceLabel)) {
      unverifiedOwnEnts.push(ent.nameZh);
      unknownContents.push(`${ent.nameZh}（${ent.id} · ${ent.evidence.sourceLabel}）`);
    } else if (ent.purchaseEligibility === 'unverified') {
      unverifiedPrereqEnts.push(ent.nameZh);
      unknownContents.push(`${ent.nameZh}（${ent.id} · 独立游玩与购买前置待核实）`);
    }
  }
  if (conflictEnts.length > 0) {
    reasons.push(`检测到 ${conflictEnts.length} 项 DLC 归属冲突（错父或非 DLC），已撤销同类目并标为待核实`);
  }
  if (unverifiedOwnEnts.length > 0) {
    reasons.push(`存在 ${unverifiedOwnEnts.length} 项 DLC 缺少归属证据，待人工核验`);
  }
  if (unverifiedPrereqEnts.length > 0) {
    reasons.push(`存在 ${unverifiedPrereqEnts.length} 项扩展包的前置购买条件待核实，请以 Steam 结算页为准`);
  }

  // Unpriced story / playable / season_pass DLCs MUST be flagged as unknown, NEVER ignored!
  const unpricedKeyDlcs: string[] = [];
  for (const ent of game.entitlements) {
    if (ent.isCrossGame || ent.isFree) continue;
    if (ent.category === 'base' || ent.category === 'unknown') continue;
    const isImportant =
      ent.category === 'story' ||
      ent.category === 'season_pass' ||
      ent.category === 'gameplay';
    if (!isImportant) continue;

    const coveredByPriced = game.offers.some((o) => {
      const snap = o.prices[region];
      if (!snap || snap.priceMinor === null || !snap.purchasable) return false;
      return o.grants.some((g) => g.entitlementId === ent.id);
    });
    const coveredByWrapper = game.entitlements.some((w) => {
      if (!w.includes?.includes(ent.id)) return false;
      return game.offers.some((o) => {
        const snap = o.prices[region];
        return Boolean(snap && snap.priceMinor !== null && snap.purchasable && o.grants.some((g) => g.entitlementId === w.id));
      });
    });

    if (!coveredByPriced && !coveredByWrapper) {
      unpricedKeyDlcs.push(ent.nameZh);
      unknownContents.push(`${ent.nameZh}（缺报价/未发售）`);
    }
  }
  if (unpricedKeyDlcs.length > 0) {
    reasons.push(`${unpricedKeyDlcs.length} 项剧情或玩法内容暂无 ${region} 报价（未当成不存在处理）`);
  }

  if ((game.deferredDlcIds?.length ?? 0) > 0) {
    reasons.push(`尚有 ${game.deferredDlcIds!.length} 项 DLC 正在分批补全`);
  }

  if ((game.unresolvedDlcIds?.length ?? 0) > 0) {
    reasons.push(`有 ${game.unresolvedDlcIds!.length} 项 DLC 暂未能获取详情或报价（未当成不存在处理）`);
    for (const uid of game.unresolvedDlcIds!) {
      unknownContents.push(`DLC ${uid}（暂未获取详情）`);
    }
  }

  const hasEstimatedBundle = game.offers.some((o) => o.prices[region]?.isEstimated);

  if (reasons.length > 0) {
    return {
      dataTrust: 'partial',
      unknownContents: [...new Set(unknownContents)],
      incompleteReason: [...new Set(reasons)].join('；') + '。',
    };
  }
  if (hasEstimatedBundle) {
    return {
      dataTrust: 'estimated',
      unknownContents: [],
      incompleteReason: '含「集齐一套」个性化捆绑包，实际金额随账号库存变化，请以 Steam 结算页为准。',
    };
  }
  return {
    dataTrust: 'complete',
    unknownContents: [],
    incompleteReason: undefined,
  };
}

export function buildDynamicGameRecord(input: {
  appId: number;
  name: string;
  region: StoreRegion;
  headerImage: string;
  shortDescription?: string;
  developers?: string[];
  publishers?: string[];
  releaseDate?: string;
  isFreeApp?: boolean;
  freeBaseVerified?: boolean;
  evidenceGaps?: string[];
  passEditions?: string[];
  expansionEditions?: NamedExpansion[];
  hasDemo?: boolean;
  packages: ExtractedPackageInfo[];
  bundles: ExtractedBundleInfo[];
  allDlcIds: number[];
  loadedDlcs: ExtractedDlcInfo[];
  itemAppMeta?: Record<number, CatalogItemMeta>;
  nowIso?: string;
}): GameRecord {
  const {
    appId,
    name,
    region,
    headerImage,
    shortDescription,
    developers,
    publishers,
    releaseDate,
    isFreeApp = false,
    hasDemo = false,
    packages,
    bundles,
    allDlcIds,
    loadedDlcs,
    itemAppMeta = {},
    nowIso = new Date().toISOString(),
  } = input;

  const patch = VERIFIED_GAME_PATCHES[appId];
  const regionMeta = MULTI_REGION_META[region];
  const currency: CurrencyCode = regionMeta.currency;
  const steamCc = regionMeta.cc;
  const validUntil = new Date(Date.parse(nowIso) + 6 * 3600 * 1000).toISOString();
  const baseEntitlementId = `app/${appId}`;
  const storeUrl = `https://store.steampowered.com/app/${appId}/?l=schinese`;

  const entMap = new Map<string, Entitlement>();
  const addEnt = (ent: Entitlement) => {
    if (!entMap.has(ent.id)) entMap.set(ent.id, ent);
  };

  addEnt({
    id: baseEntitlementId,
    appId,
    nameZh: `${name}（完整本体）`,
    nameEn: name,
    category: 'base',
    shortDesc: shortDescription,
    isFree: isFreeApp,
    evidence: {
      sourceUrl: storeUrl,
      sourceLabel: 'Steam 商店页',
      region: 'ALL',
      verifiedAt: nowIso,
      humanVerified: false,
    },
  });

  const dlcById = new Map(loadedDlcs.map((d) => [d.appid, d]));
  const caveats: string[] = [];
  if (hasDemo) {
    caveats.push('Steam 商店页面提供免费试玩版（Demo），试玩版不含完整本体内容，已排除出购买方案。');
  }

  const offers: Offer[] = [];
  const offerIds = new Set<string>();
  const allKnownDlcSet = new Set(allDlcIds);
  const extraBundleDlcIds: number[] = [];

  // 1) Process Steam Packages (`sub/`)
  let sawPartial = false;
  for (const pkg of packages) {
    if (/\bsubscription\b|\b\d+\s*(?:month|day)s?\s+membership\b|订阅|訂閱/i.test(pkg.name)) continue;
    const pkgOverride = patch?.packageOverrides?.[pkg.id];
    const pkgIso = pkg.capturedAt
      ? normalizeIsoTimestamp(pkg.capturedAt, nowIso, `package ${pkg.id} capturedAt`)
      : nowIso;
    const pkgValidUntil = pkg.capturedAt
      ? new Date(Date.parse(pkgIso) + 6 * 3600 * 1000).toISOString()
      : validUntil;
    const hasEmptyApps = pkg.apps.length === 0;
    const grantsBaseApp = pkg.apps.some((a) => a.id === appId);

    // Check if empty apps[] package has NO override -> NEVER grant or require base game!
    if (hasEmptyApps && !pkgOverride?.extraGrantIds?.length) {
      const classified = classifyEditionTier(pkg.name, name, false);
      const isUpgrade = classified === 'upgrade';
      const offerId = `sub/${pkg.id}`;
      if (offerIds.has(offerId)) continue;
      offerIds.add(offerId);

      const validPrice =
        pkg.currency === currency &&
        typeof pkg.priceMinor === 'number' &&
        Number.isSafeInteger(pkg.priceMinor) &&
        pkg.priceMinor > 0;

      offers.push({
        id: offerId,
        entityKind: 'sub',
        steamId: pkg.id,
        nameZh: pkg.name,
        nameEn: pkg.name,
        offerKind: 'fixed',
        editionTier: isUpgrade ? 'upgrade' : undefined,
        contentsIncomplete: true,
        isEditionPreset: false,
        presetNote: 'Steam 程序包接口未返回包含内容，已标记待核实，不参与自动推算。',
        grants: [],
        requires: [],
        storeUrl: `https://store.steampowered.com/sub/${pkg.id}/?l=schinese`,
        purchaseNote: `Steam 接口未返回「${pkg.name}」（sub/${pkg.id}）包含内容，请前往商店页核实。`,
        prices: {
          [region]: {
            region,
            currency,
            priceMinor: validPrice ? pkg.priceMinor! : null,
            initialPriceMinor: validPrice ? pkg.initialPriceMinor : null,
            discountPercent: validPrice ? pkg.discountPercent : 0,
            sourceUrl: pkg.sourceUrl ?? `https://store.steampowered.com/api/packagedetails?packageids=${pkg.id}&cc=${steamCc}&l=schinese`,
            sourceLabel: `Steam 商店 ${region}（实时）`,
            fetchedAt: nowIso,
            validUntil,
            purchasable: true,
            conditionNote: '包含内容为空，暂未纳入确定比价。',
          },
        },
      });
      caveats.push(`「${pkg.name}」（sub/${pkg.id}）未返回任何包含应用，已按未知内容处理。`);
      continue;
    }

    let tier = pkgOverride?.tier ?? classifyEditionTier(pkg.name, name, grantsBaseApp);
    if (tier === 'demo') continue;
    const unknownUpgrade = tier === 'upgrade' && !pkgOverride?.requires?.length;

    // Detect cross-game mini-bundle packages (e.g. "Game Alpha + Game Beta Twin Pack" or "External Pass Pack")
    // Handle bilingual Steam data: Chinese base title ("无主之地3") vs English DLC ("Borderlands 3: Digital Deluxe Extras")!
    const baseEnTitle = itemAppMeta[appId]?.name ?? '';
    const isSameBaseAnyLang = (cand: string) =>
      isSameGameByTitle(cand, name) || (baseEnTitle.length >= 4 && isSameGameByTitle(cand, baseEnTitle));

    const allAppsUnknownForeign =
      !grantsBaseApp &&
      pkg.apps.every((a) => !allKnownDlcSet.has(a.id) && itemAppMeta[a.id]?.appType !== 'dlc' && !isSameBaseAnyLang(a.name));

    const isKnownDlcOrBonusLabel = (cand: string) =>
      /(season\s*pass|expansion|dlc|soundtrack|artbook|deluxe\s*extras|bonus\s*content|extras|cosmetic|skin|outfit|季票|扩展包|装饰包|外观|皮肤|原声|特典|豪华版内容)/i.test(cand);

    const hasCrossGameInPkg =
      !pkgOverride &&
      tier !== 'upgrade' &&
      (allAppsUnknownForeign ||
        pkg.apps.some((a) => {
          if (a.id === appId || allKnownDlcSet.has(a.id)) return false;
          const meta = itemAppMeta[a.id];
          if (meta?.appType === 'dlc') return false;
          if (meta?.appType === 'game') return true;
          if (MINI_CROSS_GAME_RE.test(pkg.name)) return true;
          if (isSameBaseAnyLang(a.name) || isKnownDlcOrBonusLabel(a.name)) return false;
          return true;
        }));

    if (hasCrossGameInPkg && grantsBaseApp) {
      tier = 'collection';
    }

    const offerId = `sub/${pkg.id}`;
    if (offerIds.has(offerId)) continue;
    offerIds.add(offerId);

    const grants: OfferMembership[] = [];
    const seenGrant = new Set<string>();
    let contentsIncomplete = false;

    const pushGrant = (eid: string, humanVerified = false, sourceLabel = 'Steam packagedetails', sourceUrl?: string) => {
      if (seenGrant.has(eid)) return;
      seenGrant.add(eid);
      grants.push({
        entitlementId: eid,
        evidence: {
          sourceUrl: sourceUrl ?? `https://store.steampowered.com/sub/${pkg.id}/?l=schinese`,
          sourceLabel,
          region,
          verifiedAt: nowIso,
          humanVerified,
        },
      });
    };

    if (tier === 'partial') {
      sawPartial = true;
      const partialEntId = `scope/partial-${pkg.id}`;
      addEnt({
        id: partialEntId,
        nameZh: `${pkg.name}（部分章节内容）`,
        nameEn: pkg.name,
        category: 'unknown',
        shortDesc: pkgOverride?.note ?? '仅含部分章节，不等同于完整本体，请勿与完整版混淆。',
        evidence: pkgOverride?.evidence ?? {
          sourceUrl: `https://store.steampowered.com/sub/${pkg.id}/?l=schinese`,
          sourceLabel: 'Steam 程序包实时解析',
          region,
          verifiedAt: nowIso,
          humanVerified: false,
        },
      });
      pushGrant(partialEntId, Boolean(pkgOverride?.evidence.humanVerified), pkgOverride?.evidence.sourceLabel ?? 'Steam 程序包实时解析', pkgOverride?.evidence.sourceUrl);
    } else {
      for (const a of pkg.apps) {
        const eid = `app/${a.id}`;
        const isMain = a.id === appId;
        if (unknownUpgrade && isMain) continue;
        const isKnownDlc = allKnownDlcSet.has(a.id);
        const catalogMeta = itemAppMeta[a.id];
        const dlcInfo = dlcById.get(a.id);
        const isFromUpgrade = tier === 'upgrade';
        const isDlcByCatalog = catalogMeta?.appType === 'dlc';
        const foreign = catalogMeta?.parentAppId && catalogMeta.parentAppId !== appId;
        const unlinked = !isMain && !isKnownDlc && !catalogMeta?.appType && !pkgOverride && !isFromUpgrade;
        if (unlinked) contentsIncomplete = true;
        const isOtherGame = Boolean(foreign || unlinked) ||
          !isMain &&
          !isKnownDlc &&
          !isFromUpgrade &&
          !isDlcByCatalog &&
          (catalogMeta?.appType === 'game' ||
            (hasCrossGameInPkg && !isSameBaseAnyLang(a.name)) ||
            (!isSameBaseAnyLang(a.name) && !isKnownDlcOrBonusLabel(a.name) && pkg.apps.length > 6));

        if (!entMap.has(eid)) {
          const entName = dlcInfo?.name ?? a.name;
          const entCat = isMain || isOtherGame
            ? 'base'
            : isFromUpgrade || isKnownDlc || isDlcByCatalog || pkg.apps.length <= 6
              ? classifyDlcCategory(entName, dlcInfo?.shortDescription)
              : 'base';
          const entContainsStory =
            !isOtherGame &&
            entCat === 'season_pass' &&
            detectContainsStory(entName, dlcInfo?.shortDescription);
          addEnt({
            id: eid,
            appId: a.id,
            nameZh: entName,
            nameEn: entName,
            category: entCat,
            containsStory: entContainsStory || undefined,
            isCrossGame: isOtherGame || undefined,
            parentAppId: catalogMeta?.parentAppId ?? (isMain || isOtherGame ? undefined : appId),
            evidence: {
              sourceUrl: `https://store.steampowered.com/sub/${pkg.id}/?l=schinese`,
              sourceLabel: 'Steam packagedetails',
              region,
              verifiedAt: nowIso,
              humanVerified: false,
            },
          });
        }
        pushGrant(eid);
      }

      // Apply provisional/verified patch overrides — ALWAYS propagate `evidence.humanVerified` truthfully!
      if (pkgOverride?.extraGrantIds?.length) {
        if (pkgOverride.note) caveats.push(`「${pkg.name}」（sub/${pkg.id}）：${pkgOverride.note}`);
        for (const extraEid of pkgOverride.extraGrantIds) {
          const maybeAppId = extraEid.startsWith('app/') ? Number(extraEid.slice(4)) : NaN;
          if (Number.isInteger(maybeAppId) && maybeAppId > 0 && !entMap.has(extraEid)) {
            if (!allKnownDlcSet.has(maybeAppId) && maybeAppId !== appId) {
              extraBundleDlcIds.push(maybeAppId);
            }
            const dlcInfo = dlcById.get(maybeAppId);
            const resolvedName = dlcInfo?.name ?? itemAppMeta[maybeAppId]?.name ?? `Steam 商品 ${maybeAppId}`;
            addEnt({
              id: extraEid,
              appId: maybeAppId,
              nameZh: resolvedName,
              nameEn: resolvedName,
              category: maybeAppId === appId ? 'base' : classifyDlcCategory(resolvedName, dlcInfo?.shortDescription),
              parentAppId: maybeAppId === appId ? undefined : appId,
              evidence: pkgOverride.evidence,
            });
          }
          pushGrant(
            extraEid,
            Boolean(pkgOverride.evidence.humanVerified),
            pkgOverride.evidence.sourceLabel,
            pkgOverride.evidence.sourceUrl,
          );
        }

        if (tier === 'upgrade' && pkgOverride.extraGrantIds.includes(baseEntitlementId)) {
          const baseEnt = entMap.get(baseEntitlementId);
          if (baseEnt) {
            const subIds = [
              ...pkg.apps.filter((a) => a.id !== appId).map((a) => `app/${a.id}`),
              ...pkgOverride.extraGrantIds.filter((id) => id !== baseEntitlementId),
            ];
            const reqScopes = (pkgOverride.requires ?? []).filter((r) => r.startsWith('scope/partial-'));
            baseEnt.includes = [...new Set([...(baseEnt.includes ?? []), ...subIds, ...reqScopes])];
            for (const sid of subIds) {
              const childEnt = entMap.get(sid);
              if (childEnt) childEnt.includedInBase = true;
            }
          }
        }
      }

      // Evidence-backed wrapper containment ONLY on pure pass packages (NOT co-sale bundles, NOT cross-game wrappers!)
      const isPurePassPackage =
        !grantsBaseApp &&
        !hasCrossGameInPkg &&
        pkg.apps.length >= 2 &&
        PASS_WRAPPER_RE.test(pkg.name) &&
        !COSALE_PKG_RE.test(pkg.name);
      if (isPurePassPackage) {
        const wrapperApps = pkg.apps.filter((a) => PASS_WRAPPER_RE.test(a.name));
        if (wrapperApps.length === 1) {
          const wrapperEid = `app/${wrapperApps[0].id}`;
          const wrapperEnt = entMap.get(wrapperEid);
          if (wrapperEnt && !wrapperEnt.isCrossGame) {
            const childEids = pkg.apps
              .filter((a) => a.id !== wrapperApps[0].id && !entMap.get(`app/${a.id}`)?.isCrossGame)
              .map((a) => `app/${a.id}`);
            if (childEids.length > 0) {
              wrapperEnt.includes = [...new Set([...(wrapperEnt.includes ?? []), ...childEids])];
              wrapperEnt.category = 'season_pass';
              if (childEids.some((cid) => entMap.get(cid)?.category === 'story')) {
                wrapperEnt.containsStory = true;
              }
            }
          }
        }
      }

      // Mark incomplete honestly when:
      // 1) Deluxe/Gold/Ultimate package API only exposes the base AppID with no override; OR
      // 2) Upgrade package has NO verified prerequisite `requires`!
      const unspecifiedEdition=tier==='base' && name!==pkg.name &&
        /\bedition\b|版$/i.test(pkg.name) && !/standard edition|base edition|标准版|普通版|基础版/i.test(pkg.name);
      if (unspecifiedEdition && pkg.apps.length===1 && !pkgOverride) {
        contentsIncomplete=true;
        tier='unknown';
        caveats.push('商店只列出本体，未核实「'+pkg.name+'」的额外内容。');
      } else if (tier === 'deluxe' && pkg.apps.length <= 1 && !pkgOverride?.extraGrantIds?.length) {
        contentsIncomplete = true;
        caveats.push(
          `「${pkg.name}」（sub/${pkg.id}）的公开接口仅列出本体 AppID，实际包含的额外 DLC 未能自动展开，请以 Steam 商店说明与结算页为准。`,
        );
      } else if (tier === 'upgrade' && !pkgOverride?.requires?.length) {
        contentsIncomplete = true;
        caveats.push(
          `「${pkg.name}」（sub/${pkg.id}）为升级包，但购买前置条件未能从 Steam 公开接口完全核实，请以 Steam 结算页为准。`,
        );
      }
    }

    const validPrice =
      pkg.currency === currency &&
      typeof pkg.priceMinor === 'number' &&
      Number.isSafeInteger(pkg.priceMinor) &&
      pkg.priceMinor > 0;

    const isEditionPreset =
      pkgOverride?.isEditionPreset ??
      (tier === 'base' || tier === 'deluxe' || tier === 'partial');

    const pkgGrantIds = grants.map((g) => g.entitlementId);
    const pkgPlayability = summarizePackagePlayability(pkgGrantIds, grantsBaseApp, entMap, dlcById, appId);
    const isStandalonePkg =
      !grantsBaseApp &&
      pkgPlayability.playability === 'standalone' &&
      isStandaloneExpansionOffer(pkgGrantIds, entMap, dlcById, appId);

    if (isStandalonePkg && tier === 'dlc') {
      tier = 'expansion';
    }

    const requires: string[] = pkgOverride?.requires
      ? [...pkgOverride.requires]
      : unknownUpgrade || (!grantsBaseApp && tier !== 'partial' && !isStandalonePkg)
        ? [baseEntitlementId]
        : [];

    offers.push({
      id: offerId,
      entityKind: 'sub',
      steamId: pkg.id,
      nameZh: pkg.name,
      nameEn: pkg.name,
      offerKind: 'fixed',
      editionTier: tier,
      contentsIncomplete,
      playability: pkgPlayability.playability,
      grantsBaseCampaign: tier === 'partial' || unknownUpgrade ? false : pkgPlayability.grantsBaseCampaign,
      purchaseEligibility: unknownUpgrade ? 'unverified' : pkgOverride?.requires ? 'verified_required' : pkgPlayability.purchaseEligibility,
      isEditionPreset,
      presetNote:
        pkgOverride?.note ??
        (tier === 'partial'
          ? '部分章节版，不含完整本体全部关卡，请勿当成完整版最低价。'
          : contentsIncomplete
            ? 'Steam 接口返回信息不完整，请以商店页正文核实。'
            : undefined),
      warnsOnPartialOwned: tier === 'deluxe' || tier === 'collection',
      grants,
      requires,
      storeUrl: tier === 'upgrade' ? `https://store.steampowered.com/sub/${pkg.id}/?l=schinese` : storeUrl,
      purchaseNote:
        pkgOverride?.note ??
        `请在 Steam 商店页选择「${pkg.name}」（sub/${pkg.id}）。`,
      prices: validPrice
        ? {
            [region]: {
              region,
              currency,
              priceMinor: pkg.priceMinor!,
              initialPriceMinor: pkg.initialPriceMinor,
              discountPercent: pkg.discountPercent,
              sourceUrl: pkg.sourceUrl ?? `https://store.steampowered.com/api/packagedetails?packageids=${pkg.id}&cc=${steamCc}&l=schinese`,
              sourceLabel: `Steam 商店 ${region}（实时）`,
              fetchedAt: pkgIso,
              promoEndsAt: pkg.promoEndsAt,
              validUntil: pkgValidUntil,
              purchasable: true,
              conditionNote: contentsIncomplete
                ? '豪华/升级包公开接口信息不完整，请以结算页核实。'
                : undefined,
            },
          }
        : {
            [region]: {
              region,
              currency,
              priceMinor: null,
              sourceUrl: storeUrl,
              sourceLabel: `Steam 商店 ${region}`,
              fetchedAt: pkgIso,
              validUntil: pkgValidUntil,
              purchasable: true,
              conditionNote: '当前未取到同区有效报价，未按 0 元处理。',
            },
          },
    });
  }

  if (sawPartial) {
    entMap.get(baseEntitlementId)!.isFree = false;
    caveats.push(
      '检测到部分章节版（如 Part One），已与完整本体严格分离；商店列表页常显示部分章节的低价，请勿误当完整本体价格。',
    );
  }

  if (isFreeApp && input.freeBaseVerified && !sawPartial) {
    offers.push({
      id: 'app/free-' + appId, steamId:appId, entityKind:'app', nameZh:name, nameEn:name, offerKind:'fixed',
      editionTier:'base', purchaseEligibility:'verified_none', grants:[{entitlementId:baseEntitlementId,evidence:entMap.get(baseEntitlementId)!.evidence}],
      requires:[], storeUrl, prices:{[region]:{region,currency,priceMinor:0,sourceUrl:storeUrl,
        sourceLabel:'Steam 免费游戏',fetchedAt:nowIso,validUntil,purchasable:true}},
    });
  }

  // 2) Process Steam Bundles (`bundle/`)
  const titleCounts = new Map<string, number>();
  for (const bun of bundles) {
    const t = decodeHtmlSimple((bun.title || '').trim());
    if (t) titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1);
  }

  for (const bun of bundles) {
    const bd = bun.bundleData;
    const rawItems = Array.isArray(bd?.m_rgItems) ? bd!.m_rgItems : [];
    if (rawItems.length === 0) continue;

    const offerId = `bundle/${bun.id}`;
    if (offerIds.has(offerId)) continue;

    const bunTitleRaw = decodeHtmlSimple((bun.title || `捆绑包 ${bun.id}`).trim());
    const descIdentity = extractBundleEditionIdentity(bunTitleRaw, bun.description);
    const looksLikeCrossGameTitle =
      /(collection|trilogy|saga|anthology|franchise|series|合集|三部曲|典藏|系列)/i.test(bunTitleRaw) ||
      MINI_CROSS_GAME_RE.test(bunTitleRaw);
    // Bundle membership only comes from Steam item IDs. Neither the title nor size
    // establishes which game a related DLC belongs to.
    const otherGame = rawItems.some(it=>it.m_rgIncludedAppIDs?.some(x=>x!==appId && itemAppMeta[x]?.appType==='game' && !allKnownDlcSet.has(x)));
    const linked = (id:number) => {
      const meta = itemAppMeta[id];
      if (meta?.parentAppId) return meta.parentAppId === appId;
      return allKnownDlcSet.has(id) || (meta?.appType === 'dlc' && !otherGame);
    };
    if (!rawItems.some(it=>it.m_rgIncludedAppIDs?.some(x=>x===appId || linked(x)))) continue;
    const isTogether = bd?.m_bMustPurchaseAsSet === 1 || bd?.m_bMustPurchaseAsSet === true;
    const discPct = Number(bd?.m_nDiscountPct ?? 0) || 0;
    const bundleGrants: OfferMembership[] = [];
    const completeItems: CompleteBundleItemPrice[] = [];
    const seenGrant = new Set<string>();
    let totalFinal = 0;
    let totalBase = 0;
    let hasMainOrOwnDlc = false;
    let containsOtherGame = false;
    const seenPackages = new Set<number>();
    let bundleBroken = ![0,1,true,false].includes(bd?.m_bMustPurchaseAsSet as number | boolean);
    let bundleMissingApp = false;

    const bundleFreeAppSet = new Set(
      Array.isArray(bun.freeItemAppIds)
        ? bun.freeItemAppIds.filter((n) => Number.isInteger(n) && n > 0)
        : [],
    );
    const hasOfficialPrice =
      typeof bun.officialPriceMinor === 'number' &&
      Number.isSafeInteger(bun.officialPriceMinor) &&
      bun.officialPriceMinor > 0;
    const officialCurrencyOk =
      !bun.officialCurrency || bun.officialCurrency === currency;
    const rawBundleSum = rawItems.reduce((acc, it) => {
      const pf = it?.m_nFinalPriceWithBundleDiscount;
      return typeof pf === 'number' && Number.isSafeInteger(pf) && pf >= 0 ? acc + pf : Number.NaN;
    }, 0);
    const officialTotalMatches =
      hasOfficialPrice &&
      officialCurrencyOk &&
      Number.isSafeInteger(rawBundleSum) &&
      rawBundleSum === bun.officialPriceMinor;
    let bundleIncludedZeroCount = 0;

    for (const item of rawItems) {
      if (!isValidPositiveIntId(item.m_nPackageID) || seenPackages.has(item.m_nPackageID)) bundleBroken = true;
      seenPackages.add(item.m_nPackageID);
      const appIds = Array.isArray(item.m_rgIncludedAppIDs)
        ? item.m_rgIncludedAppIDs.filter((n) => Number.isInteger(n) && n > 0)
        : [];
      if (appIds.length === 0 || !item.m_rgIncludedAppIDs.every(isValidPositiveIntId)) {
        bundleBroken = true;
        bundleMissingApp = true;
        continue;
      }

      const itemEntIds: string[] = [];
      for (const aId of appIds) {
        const eid = `app/${aId}`;
        const isMain = aId === appId;
        const meta = itemAppMeta[aId];
        const isCatalogDlc = meta?.appType === 'dlc';
        const isCatalogOtherGame = !isMain && meta?.appType === 'game';
        const isOwnDlc = !isMain && linked(aId);
        if (isCatalogOtherGame || (!isMain && !isOwnDlc)) containsOtherGame = true;
        if (isMain || isOwnDlc) hasMainOrOwnDlc = true;
        if (!isMain && isOwnDlc && !allKnownDlcSet.has(aId) && !dlcById.has(aId)) {
          extraBundleDlcIds.push(aId);
        }
        if (!entMap.has(eid)) {
          const dlcInfo = dlcById.get(aId);
          const entName = dlcInfo?.name ?? meta?.name ?? `Steam 商品 ${aId}`;
          const entCat = isMain || (!isOwnDlc && !isCatalogDlc)
            ? 'base'
            : classifyDlcCategory(entName, dlcInfo?.shortDescription);
          const entContainsStory =
            isOwnDlc &&
            entCat === 'season_pass' &&
            detectContainsStory(entName, dlcInfo?.shortDescription);
          addEnt({
            id: eid,
            appId: aId,
            nameZh: entName,
            nameEn: entName,
            category: entCat,
            containsStory: entContainsStory || undefined,
            isCrossGame: (!isMain && !isOwnDlc) || undefined,
            parentAppId: meta?.parentAppId ?? (isOwnDlc ? appId : undefined),
            evidence: {
              sourceUrl: `https://store.steampowered.com/bundle/${bun.id}/?l=schinese`,
              sourceLabel: 'Steam 捆绑包数据',
              region,
              verifiedAt: nowIso,
              humanVerified: false,
            },
          });
        }
        itemEntIds.push(eid);
        if (!seenGrant.has(eid)) {
          seenGrant.add(eid);
          bundleGrants.push({
            entitlementId: eid,
            evidence: {
              sourceUrl: `https://store.steampowered.com/bundle/${bun.id}/?l=schinese`,
              sourceLabel: 'Steam data-ds-bundle-data',
              region,
              verifiedAt: nowIso,
              humanVerified: false,
            },
          });
        }
      }

      // 4-Dimension Bundle Price Validation:
      // 1) Numeric validity (non-negative safe integers, discounted <= final <= base)
      // 2) Legitimate 0/0/0 bundled inclusions (e.g. BL3 bundle/94516, Civ VI bundle/21432):
      //    - Verified free items (isFree or HTML "Free") -> valid
      //    - Verified by official bundle HTML price matching sum(withBundle) -> valid (even if sub-item has standalone store price because Season Pass already covers it in this bundle!)
      //    - Offline/snapshot 0/0/0 with NO contradicting standalone paid price -> valid bundled inclusion (marked isBundleIncludedZero: true so CTS never quotes ¥0.00!)
      //    - Unverified 0/0/0 contradicting a known standalone paid price WITHOUT official HTML match -> REJECTED!
      //    - Paid base (pBase > 0) suddenly dropping to pFinal === 0 without free confirmation -> REJECTED!
      const pFinal = item.m_nFinalPriceWithBundleDiscount;
      const pBase = item.m_nBasePriceInCents;
      const pItemFinal = item.m_nFinalPriceInCents;
      const allItemAppsKnownFree = appIds.every((id) => Boolean(dlcById.get(id)?.isFree || (id === appId && isFreeApp)));
      const allItemAppsBundleFreeHtml = appIds.length > 0 && appIds.every((id) => bundleFreeAppSet.has(id));
      const isTripleZero = pBase === 0 && pItemFinal === 0 && pFinal === 0;
      // NEW-02 fix: Only allow 0/0/0 bundled inclusion when:
      //  (a) Steam's official bundle HTML price explicitly matches sum(m_nFinalPriceWithBundleDiscount), OR
      //  (b) it is a fixed must-purchase-together bundle AND every app in the 0/0/0 row has confirmed
      //      appdetails showing no standalone price and no standalone packages (bundle-only item).
      // NEVER accept unverified 0/0/0 when official price is absent/mismatched and DLC metadata is missing!
      const allItemAppsConfirmedBundleOnly =
        appIds.length > 0 &&
        appIds.every((id) => {
          const di = dlcById.get(id);
          return Boolean(di && !di.isFree && di.priceMinor === null && (!di.packages || di.packages.length === 0));
        });
      const isBundleIncludedZero =
        isTripleZero &&
        !allItemAppsKnownFree &&
        !allItemAppsBundleFreeHtml &&
        (officialTotalMatches || (isTogether && allItemAppsConfirmedBundleOnly));
      const zeroPriceVerified =
        allItemAppsKnownFree ||
        allItemAppsBundleFreeHtml ||
        isBundleIncludedZero ||
        (officialTotalMatches && pBase === 0 && pItemFinal === 0);
      const priceOk =
        typeof pFinal === 'number' &&
        Number.isSafeInteger(pFinal) &&
        pFinal >= 0 &&
        typeof pBase === 'number' &&
        Number.isSafeInteger(pBase) &&
        pBase >= 0 &&
        typeof pItemFinal === 'number' &&
        Number.isSafeInteger(pItemFinal) &&
        pItemFinal >= 0 &&
        pFinal <= pBase &&
        pFinal <= pItemFinal && pItemFinal <= pBase &&
        (pFinal > 0 || zeroPriceVerified);

      if (!priceOk) {
        bundleBroken = true;
      } else {
        if (isBundleIncludedZero) bundleIncludedZeroCount++;
        completeItems.push({
          packageId: item.m_nPackageID,
          entitlementIds: itemEntIds,
          priceMinor: pFinal,
          basePriceMinor: pBase,
          finalPriceMinor: pItemFinal,
          ...(isBundleIncludedZero ? { isBundleIncludedZero: true } : {}),
        });
        totalFinal += pFinal;
        totalBase += pBase;
      }
    }

    if (!officialCurrencyOk || (hasOfficialPrice && !bundleBroken && totalFinal !== bun.officialPriceMinor)) {
      bundleBroken = true;
    }
    if (!bundleBroken && totalFinal === 0 && !bundleGrants.every((g) => Boolean(entMap.get(g.entitlementId)?.isFree))) {
      bundleBroken = true;
    }

    if (!hasMainOrOwnDlc || bundleGrants.length === 0) continue;
    offerIds.add(offerId);

    const displayTitle = resolveBundleDisplayTitle(
      bunTitleRaw,
      bun.description,
      rawItems.length,
      (titleCounts.get(bunTitleRaw) ?? 0) > 1,
    );

    const isSingleGameEditionDesc =
      Boolean(descIdentity && descIdentity.includes(name) && !rawItems.some((it) => (it.m_rgIncludedAppIDs ?? []).some((x) => x !== appId && itemAppMeta[x]?.appType === 'game')));

    const hasCrossGame =
      !isSingleGameEditionDesc &&
      (containsOtherGame ||
        rawItems.some((it) =>
          (it.m_rgIncludedAppIDs ?? []).some((x) => {
            if (x === appId) return false;
            return Boolean(entMap.get(`app/${x}`)?.isCrossGame);
          }),
        ));

    // Dimension 4: Bundle purchase eligibility (`requires`).
    // Non-base bundles granting any base-requiring DLC of the current game (e.g. MHW bundle/13009,
    // HITMAN bundle/30335, bundle/47369) MUST require `baseEntitlementId`!
    const bundleGrantsBase = bundleGrants.some((g) => g.entitlementId === baseEntitlementId);
    const bundleNeedsBase =
      !bundleGrantsBase &&
      bundleGrants.some((g) => {
        const ent = entMap.get(g.entitlementId);
        if (!ent || ent.isCrossGame) return false;
        const aId = ent.appId;
        const belongsToCurrentGame =
          ent.parentAppId === appId ||
          (typeof aId === 'number' && allKnownDlcSet.has(aId));
        return belongsToCurrentGame && ent.playability !== 'standalone';
      });
    const bundleRequires = bundleNeedsBase ? [baseEntitlementId] : [];
    const zeroBundledNote =
      !isTogether && bundleIncludedZeroCount > 0
        ? `（含 ${bundleIncludedZeroCount} 项无独立售价的随包项；若已拥全部有价项，请以 Steam 结算页为准）`
        : '';

    // NEW-10 + Directive #6: If cross-game status cannot be confirmed because itemAppMeta is missing
    // for non-base/non-known-DLC items AND the title doesn't clearly prove a single-game edition or
    // explicit cross-game collection, mark editionTier as 'unknown' rather than guessing 'deluxe'!
    const hasMissingItemMeta = rawItems.some((it) =>
      (it.m_rgIncludedAppIDs ?? []).some(
        (x) => x !== appId && !allKnownDlcSet.has(x) && !itemAppMeta[x]?.appType,
      ),
    );
    const titleClearlySingleEdition =
      !MINI_CROSS_GAME_RE.test(bunTitleRaw) &&
      !looksLikeCrossGameTitle &&
      /(deluxe|gold|ultimate|definitive|complete|goty|game of the year|premium|collector|anniversary|royal|legendary|豪华|黄金|终极|决定版|年度版|完全版)/i.test(
        bunTitleRaw,
      );
    const strongCollectionRe =
      /(collection|trilogy|saga|anthology|franchise|series|twin\s*pack|double\s*pack|dual\s*pack|合集|三部曲|典藏合集|系列同捆|双作|两部|》\s*[和与及]\s*《|\s+x\s+|×)/i;
    const titleClearlyCollection =
      strongCollectionRe.test(bunTitleRaw) ||
      ((hasMissingItemMeta || containsOtherGame) && MINI_CROSS_GAME_RE.test(bunTitleRaw));
    const resolvedBundleTier: EditionTier = (hasCrossGame && (!hasMissingItemMeta || otherGame)) || titleClearlyCollection
      ? 'collection'
      : !bundleGrantsBase
        ? 'dlc'
        : hasMissingItemMeta && !titleClearlySingleEdition && !isSingleGameEditionDesc
          ? 'unknown'
          : 'deluxe';

    offers.push({
      id: offerId,
      entityKind: 'bundle',
      steamId: bun.id,
      nameZh: displayTitle,
      nameEn: displayTitle,
      offerKind: isTogether ? 'together' : 'complete',
      editionTier: resolvedBundleTier,
      contentsIncomplete: bundleMissingApp || hasMissingItemMeta || resolvedBundleTier === 'unknown',
      grants: bundleGrants,
      requires: bundleRequires,
      storeUrl: `https://store.steampowered.com/bundle/${bun.id}/?l=schinese`,
      prices: {
        [region]: bundleBroken
          ? {
              region,
              currency,
              priceMinor: null,
              sourceUrl: `https://store.steampowered.com/bundle/${bun.id}/?cc=${steamCc}&l=schinese`,
              sourceLabel: `Steam 捆绑包 ${region}`,
              fetchedAt: nowIso,
              validUntil,
              purchasable: true,
              conditionNote: '捆绑包内存在缺价、异常折价或缺失商品 ID 的条目，未使用小计金额参与比价。',
            }
          : {
              region,
              currency,
              priceMinor: totalFinal,
              promoEndsAt: bun.promoEndsAt,
              initialPriceMinor: totalBase > 0 ? totalBase : null,
              discountPercent: totalBase > 0 ? Math.round(((totalBase - totalFinal) / totalBase) * 100) : 0,
              bundleDiscountPct: discPct,
              sourceUrl: `https://store.steampowered.com/bundle/${bun.id}/?cc=${steamCc}&l=schinese`,
              sourceLabel: `Steam 捆绑包 ${region}（实时）`,
              fetchedAt: nowIso,
              validUntil,
              promoLabel: isTogether
                ? `必须一并购买${discPct > 0 ? ` · 额外 -${discPct}%` : ''}`
                : `集齐一套 · 个性化估算${discPct > 0 ? ` · 额外 -${discPct}%` : ''}`,
              conditionNote: isTogether
                ? undefined
                : `「集齐一套」个性化结算价随账号库存动态扣减，当前按未拥项估算，请以 Steam 结算页为准。${zeroBundledNote}`,
              purchasable: true,
              isEstimated: !isTogether,
              completeItems: !isTogether ? completeItems : undefined,
            },
      },
    });
  }

  // 3) Process individual loaded DLCs using the SINGLE shared helper (`applyDlcEntryToGraph`)
  for (const dlc of loadedDlcs) {
    applyDlcEntryToGraph({
      dlc,
      gameAppId: appId,
      baseEntitlementId,
      region,
      currency,
      nowIso,
      validUntil,
      sourceLabel: 'Steam DLC 实时解析',
      entMap,
      offers,
      offerIds,
    });
  }

  // Region-checked Store descriptions may precede the appdetails batch.
  for(const e of entMap.values()){
    if(e.appId && !e.isCrossGame && e.parentAppId===appId && e.category==='gameplay' &&
      itemAppMeta[e.appId]?.parentAppId===appId && itemAppMeta[e.appId]?.storyEvidence)e.category='story';
  }
  applyPassLists(entMap, loadedDlcs, appId);
  const passes = loadedDlcs.filter(
    (d) =>
      (d.fullgameAppId ?? d.parentAppId) === appId &&
      entMap.get('app/' + d.appid)?.category === 'season_pass' &&
      !entMap.get('app/' + d.appid)?.isCrossGame,
  );
  for (const d of loadedDlcs) {
    if (!d.mediaExtras || !d.includedExpansionName || d.fullgameAppId !== appId) continue;
    const media = entMap.get('app/' + d.appid);
    const candidates = loadedDlcs.filter(
      (x) =>
        x.appid !== d.appid &&
        x.fullgameAppId === appId &&
        cleanTitle(x.name) === cleanTitle(d.includedExpansionName!),
    );
    if (media && !media.isCrossGame && candidates.length === 1) {
      const child = entMap.get('app/' + candidates[0].appid);
      if (child && !child.isCrossGame && child.category === 'story') media.includes = [child.id];
    }
  }
  const assignments: { edition: string; entitlementId: string; lang: string }[] = [];
  if (passes.length === 1) {
    const wrapper = entMap.get('app/' + passes[0].appid)!;
    for (const key of input.passEditions ?? [])
      assignments.push({ edition: key, entitlementId: wrapper.id, lang: 'schinese' });
    for (const d of loadedDlcs) {
      const child = entMap.get('app/' + d.appid);
      if (
        d.declaredSeasonGrant &&
        child &&
        child.id !== wrapper.id &&
        child.parentAppId === appId &&
        !child.isCrossGame &&
        child.category !== 'unknown' &&
        child.category !== 'season_pass'
      ) {
        wrapper.includes = [...new Set([...(wrapper.includes ?? []), child.id])];
        if (child.category === 'story') wrapper.containsStory = true;
        wrapper.evidence = {
          ...wrapper.evidence,
          sourceUrl: 'https://store.steampowered.com/app/' + d.appid + '/?l=english',
          sourceLabel: 'Steam 扩展页面明确说明季票包含',
          humanVerified: false,
        };
      }
    }
  }
  for (const item of input.expansionEditions ?? []) {
    const matches = loadedDlcs.filter((d) => {
      const child = entMap.get('app/' + d.appid);
      if (!child || child.isCrossGame || child.parentAppId !== appId || child.category === 'unknown') return false;
      const key = cleanTitle(item.name);
      return (
        key.length >= 4 &&
        [d.name, child.nameZh, child.nameEn].some((name) =>
          [name, name.replace(/^.*?(?:[:：]|\s+[-–—])\s*/, '')].some((x) => cleanTitle(x) === key),
        )
      );
    });
    if (matches.length === 1)
      assignments.push({ edition: item.edition, entitlementId: 'app/' + matches[0].appid, lang: 'english' });
  }
  for (const { edition, entitlementId, lang } of assignments) {
    const matches = offers.filter(
      (o) =>
        o.entityKind === 'sub' &&
        o.editionTier === 'deluxe' &&
        editionCode(o.nameZh) === edition &&
        o.grants.some((g) => g.entitlementId === baseEntitlementId),
    );
    if (matches.length !== 1 || matches[0].grants.some((g) => g.entitlementId === entitlementId)) continue;
    matches[0].purchaseEligibility = 'unverified';
    matches[0].grants.push({
      entitlementId,
      evidence: {
        sourceLabel: 'Steam 商店版本说明',
        sourceUrl: 'https://store.steampowered.com/app/' + appId + '/?l=' + lang,
        region,
        verifiedAt: nowIso,
        humanVerified: false,
      },
    });
  }
  const loadedDlcSet = new Set(loadedDlcs.map((d) => d.appid));
  const combinedAllDlcIds = [...new Set([...allDlcIds, ...extraBundleDlcIds])];
  const deferredDlcIds = combinedAllDlcIds.filter((id) => !loadedDlcSet.has(id));

  caveats.push(
    '下单前请在 Steam 核对账号可购内容和最终金额。',
  );

  const game: GameRecord = {
    appId,
    slug: `app-${appId}`,
    nameZh: name,
    nameEn: itemAppMeta[appId]?.name || name,
    aliases: [],
    developer: developers?.[0] ?? '未知',
    publisher: publishers?.[0] ?? '未知',
    releaseDate: releaseDate ?? '未知',
    shortSummary: shortDescription ?? `${name} 实时版本与 DLC 对比`,
    headerImage,
    imageAttribution: 'Steam 公开商店头图（版权归各自发行商所有）',
    storeUrl,
    catalogVerifiedAt: nowIso,
    supportedRegions: [region],
    baseEntitlementId,
    caveats,
    catalogMode: 'dynamic',
    evidenceGaps: input.evidenceGaps,
    hasDemo,
    deferredDlcIds,
    totalDlcCount: combinedAllDlcIds.length,
    entitlements: [...entMap.values()],
    offers,
  };

  const trust = recomputeDataTrust(game, region);
  game.dataTrust = trust.dataTrust;
  game.unknownContents = trust.unknownContents;
  game.incompleteReason = trust.incompleteReason;
  return game;
}

/**
 * Merges a newly fetched batch of DLCs into an existing dynamic GameRecord
 * using the EXACT SAME `applyDlcEntryToGraph` helper as initial parsing!
 */
export function mergeDlcBatchIntoGame(
  game: GameRecord,
  newDlcs: ExtractedDlcInfo[],
  region: StoreRegion,
  nowIso: string = new Date().toISOString(),
): GameRecord {
  const safeNowIso = normalizeIsoTimestamp(nowIso, new Date().toISOString(), 'mergeDlcBatchIntoGame');
  const currency: CurrencyCode = MULTI_REGION_META[region].currency;
  const validUntil = new Date(Date.parse(safeNowIso) + 6 * 3600 * 1000).toISOString();
  const entMap = new Map(game.entitlements.map((e) => [e.id, { ...e }]));
  const nextOffers = game.offers.map((o) => ({ ...o, grants: [...o.grants], requires: [...o.requires] }));
  const offerIds = new Set(nextOffers.map((o) => o.id));
  const mergedIds = new Set<number>();

  for (const dlc of newDlcs) {
    mergedIds.add(dlc.appid);
    applyDlcEntryToGraph({
      dlc,
      gameAppId: game.appId,
      baseEntitlementId: game.baseEntitlementId,
      region,
      currency,
      nowIso: safeNowIso,
      validUntil,
      sourceLabel: 'Steam DLC 分批加载',
      entMap,
      offers: nextOffers,
      offerIds,
    });
  }

  applyPassLists(entMap,newDlcs,game.appId);
  const updated: GameRecord = {
    ...game,
    entitlements: [...entMap.values()],
    offers: nextOffers,
    deferredDlcIds: (game.deferredDlcIds ?? []).filter((id) => !mergedIds.has(id)),
    unresolvedDlcIds: (game.unresolvedDlcIds ?? []).filter((id) => !mergedIds.has(id)),
  };
  const trust = recomputeDataTrust(updated, region);
  updated.dataTrust = trust.dataTrust;
  updated.unknownContents = trust.unknownContents;
  updated.incompleteReason = trust.incompleteReason;
  return updated;
}

/**
 * Records DLC IDs that failed to return from a batch request so they stop auto-retrying
 * in a loop while honestly keeping `dataTrust: 'partial'` and allowing manual retry.
 */
export function recordUnresolvedDlcIds(
  game: GameRecord,
  ids: number[],
  region: StoreRegion,
  keepDeferred = false,
): GameRecord {
  const idSet = new Set(ids);
  const updated: GameRecord = {
    ...game,
    deferredDlcIds: keepDeferred
      ? game.deferredDlcIds
      : (game.deferredDlcIds ?? []).filter((id) => !idSet.has(id)),
    unresolvedDlcIds: [...new Set([...(game.unresolvedDlcIds ?? []), ...ids])],
  };
  const trust = recomputeDataTrust(updated, region);
  updated.dataTrust = trust.dataTrust;
  updated.unknownContents = trust.unknownContents;
  updated.incompleteReason = trust.incompleteReason;
  return updated;
}
