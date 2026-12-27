import re4 from '../src/data/games/2050650.json';
import re8 from '../src/data/games/1196590.json';
import cp2077 from '../src/data/games/1091500.json';
import sottr from '../src/data/games/750920.json';
import metro from '../src/data/games/412020.json';
import type { CurrencyCode, GameRecord, StoreRegion } from '../src/types/catalog';
import { isSupportedRegion, MULTI_REGION_META } from '../src/lib/regions';
import {
  buildCatalogExactQuery,
  buildCatalogPrefixQuery,
  buildCatalogSubstringQuery,
  hasNumericTokenBoundary,
  normalizeCompactKey,
  normalizeSearchKey,
  resolveInput,
} from '../src/lib/steamIndex';
import { matchCuratedGame } from '../src/lib/search';
import { createSteamLookup, type OnDemandGamePayload } from '../src/lib/onDemand';
import { parseSteamProfileInput } from '../src/lib/steamInventory';
import {
  computeOfferHistorySummary,
  shouldRecordSnapshot,
  type OfferHistorySummary,
  type PriceSnapshotPoint,
} from '../src/lib/priceHistory';
import {
  buildDynamicGameRecord,
  extractBundleFreeItemAppIds,
  extractStoreHtmlPrerequisites,
  type CatalogItemMeta,
  type ExtractedBundleInfo,
  type ExtractedDlcInfo,
  type ExtractedPackageInfo,
  type RawBundleData,
} from '../src/lib/steamParser';
import { VERIFIED_GAME_PATCHES } from '../src/data/verifiedPatches';

interface Env {
  ASSETS: Fetcher;
  DB?: D1Database;
  PREVIEW_MODE?: string;
  LIVE_STORE_ENABLED?: string;
  LOCAL_STEAM_BRIDGE?: string;
  SITE_ORIGIN?: string;
  STEAM_WEB_API_KEY?: string;
}

function getStoreApiBase(env: Env, previewMode: boolean): string {
  // NEW-05 fix: Remove temporary test port 8791; only allow 127.0.0.1:8789 in preview mode.
  if (previewMode && env.LOCAL_STEAM_BRIDGE === 'http://127.0.0.1:8789') {
    return env.LOCAL_STEAM_BRIDGE;
  }
  return 'https://store.steampowered.com';
}

const DATA_VERSION = 'v1.3.5';
const AGE_COOKIES = 'birthtime=283993201; wants_mature_content=1; lastagecheckage=1-0-1979';

// BUG-14 fix: Module-level singleton lookup cache so in-isolate hot cache, single-flight coalescing,
// and consecutive-failure circuit breaker ACTUALLY persist across HTTP requests!
const STEAM_LOOKUP_SINGLETONS = new Map<string, ReturnType<typeof createSteamLookup>>();
function getSteamLookup(allowStore: boolean, storeOrigin: string): ReturnType<typeof createSteamLookup> {
  const key = `${allowStore ? '1' : '0'}:${storeOrigin}`;
  let inst = STEAM_LOOKUP_SINGLETONS.get(key);
  if (!inst) {
    inst = createSteamLookup({ allowStore, storeOrigin });
    STEAM_LOOKUP_SINGLETONS.set(key, inst);
  }
  return inst;
}

// BUG-14 fix: Short-TTL cache, in-flight coalescing, and per-IP sliding-window rate limiter for /api/inventory
const INVENTORY_CACHE = new Map<string, { status: number; body: unknown; expiresAt: number }>();
const INVENTORY_PENDING = new Map<string, Promise<{ status: number; body: unknown }>>();
const INVENTORY_RATE_WINDOW = new Map<string, number[]>();
const INVENTORY_RATE_LIMIT_MAX = 15;
const INVENTORY_RATE_WINDOW_MS = 60 * 1000;

function checkInventoryRateLimit(clientKey: string, nowMs: number): boolean {
  if (INVENTORY_RATE_WINDOW.size > 256) {
    const oldest = INVENTORY_RATE_WINDOW.keys().next().value;
    if (oldest !== undefined) INVENTORY_RATE_WINDOW.delete(oldest);
  }
  const prev = (INVENTORY_RATE_WINDOW.get(clientKey) ?? []).filter((ts) => nowMs - ts < INVENTORY_RATE_WINDOW_MS);
  if (prev.length >= INVENTORY_RATE_LIMIT_MAX) {
    INVENTORY_RATE_WINDOW.set(clientKey, prev);
    return false;
  }
  prev.push(nowMs);
  INVENTORY_RATE_WINDOW.set(clientKey, prev);
  return true;
}

// BUG-15 fix: Shared immutable snapshot + materialized stats recorder used by BOTH cron AND dynamic game detail!
async function recordPriceSnapshotToD1(db: D1Database, pt: PriceSnapshotPoint): Promise<void> {
  if (pt.isEstimated || !Number.isSafeInteger(pt.priceMinor) || pt.priceMinor < 0) return;
  try {
    const lastRow = await db
      .prepare('SELECT price_minor, discount_percent, currency, captured_at FROM price_snapshots WHERE offer_id = ? AND region = ? ORDER BY captured_at DESC LIMIT 1')
      .bind(pt.offerId, pt.region)
      .first<{ price_minor: number; discount_percent: number; currency: CurrencyCode; captured_at: string }>();
    const lastPt: PriceSnapshotPoint | null = lastRow
      ? {
          ...pt,
          currency: lastRow.currency,
          priceMinor: lastRow.price_minor,
          discountPercent: lastRow.discount_percent,
          capturedAt: lastRow.captured_at,
        }
      : null;
    if (!shouldRecordSnapshot(lastPt, pt)) return;

    const ins = await db
      .prepare(
        'INSERT OR IGNORE INTO price_snapshots (appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, promo_ends_at, source_url, source_kind, is_estimated, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
      )
      .bind(
        pt.appid,
        pt.offerId,
        pt.region,
        pt.currency,
        pt.priceMinor,
        pt.initialMinor ?? null,
        pt.discountPercent,
        pt.promoEndsAt ?? null,
        pt.sourceUrl,
        pt.sourceKind,
        pt.capturedAt,
      )
      .run();

    // NEW-06 fix: Only update materialized price_history_stats when a NEW snapshot row was inserted!
    // Duplicate timestamps ignored by INSERT OR IGNORE must NOT inflate sample_count.
    if (!ins.meta || (ins.meta.changes ?? 0) === 0) {
      return;
    }

    await db
      .prepare(
        `INSERT INTO price_history_stats (offer_id, region, appid, currency, tracking_started_at, low_price_minor, low_recorded_at, high_price_minor, latest_price_minor, latest_recorded_at, latest_discount_percent, sample_count, promo_change_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)
         ON CONFLICT(offer_id, region) DO UPDATE SET
           low_price_minor = CASE WHEN excluded.latest_price_minor < price_history_stats.low_price_minor THEN excluded.latest_price_minor ELSE price_history_stats.low_price_minor END,
           low_recorded_at = CASE WHEN excluded.latest_price_minor < price_history_stats.low_price_minor THEN excluded.latest_recorded_at ELSE price_history_stats.low_recorded_at END,
           high_price_minor = CASE WHEN excluded.latest_price_minor > price_history_stats.high_price_minor THEN excluded.latest_price_minor ELSE price_history_stats.high_price_minor END,
           promo_change_count = price_history_stats.promo_change_count + CASE WHEN excluded.latest_price_minor != price_history_stats.latest_price_minor OR excluded.latest_discount_percent != price_history_stats.latest_discount_percent THEN 1 ELSE 0 END,
           latest_price_minor = excluded.latest_price_minor,
           latest_recorded_at = excluded.latest_recorded_at,
           latest_discount_percent = excluded.latest_discount_percent,
           sample_count = price_history_stats.sample_count + 1`,
      )
      .bind(
        pt.offerId,
        pt.region,
        pt.appid,
        pt.currency,
        pt.capturedAt,
        pt.priceMinor,
        pt.capturedAt,
        pt.priceMinor,
        pt.priceMinor,
        pt.capturedAt,
        pt.discountPercent,
      )
      .run();
  } catch {
    // Migration 0002 may not be applied yet; never break primary responses
  }
}

function inferHtmlCurrency(html: string, region: StoreRegion): CurrencyCode | null {
  const metaCur = html.match(/itemprop="priceCurrency"\s+content="([A-Z]{3})"/i)?.[1]?.toUpperCase();
  if (metaCur && ['CNY', 'USD', 'JPY', 'HKD', 'TWD', 'GBP', 'EUR'].includes(metaCur)) {
    return metaCur as CurrencyCode;
  }
  const priceText =
    html.match(/class="discount_final_price"[^>]*>([^<]+)</)?.[1] ??
    html.match(/class="game_purchase_price price"[^>]*>([^<]+)</)?.[1] ??
    '';
  if (/HK\$/i.test(priceText)) return 'HKD';
  if (/NT\$/i.test(priceText)) return 'TWD';
  if (/£/.test(priceText)) return 'GBP';
  if (/€/.test(priceText)) return 'EUR';
  if (/\$/.test(priceText)) return 'USD';
  if (/[¥￥]/.test(priceText)) return region === 'JP' ? 'JPY' : 'CNY';
  return null;
}

function extractBundleOfficialPriceMinor(html: string, bundleId: number): number | null {
  const blockMatch = html.match(
    new RegExp(`data-ds-bundleid="${bundleId}"[\\s\\S]{0,12000}?class="game_purchase_action"[\\s\\S]{0,2500}?data-price-final="(\\d+)"`, 'i'),
  );
  const rawOfficial =
    blockMatch?.[1] ??
    html.match(/game_purchase_discount[^>]*data-price-final="(\d+)"/i)?.[1] ??
    html.match(/game_purchase_price[^>]*data-price-final="(\d+)"/i)?.[1];
  const parsed = rawOfficial ? Number.parseInt(rawOfficial, 10) : null;
  return parsed !== null && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function fetchWithTimeout(url: string | URL, ms: number, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAppHtmlMeta(
  appid: number,
  region: StoreRegion,
  apiBase: string,
): Promise<{
  ok: boolean;
  subs: number[];
  bundleIds: number[];
  hasDemo: boolean;
  dlcBubbleBaseAppId: number | null;
  hasBaseGameRequirementNotice: boolean;
  baseGameRequirementText?: string;
  hasOwnPurchaseBox: boolean;
}> {
  const cc = MULTI_REGION_META[region].cc;
  const empty = {
    ok: false,
    subs: [],
    bundleIds: [],
    hasDemo: false,
    dlcBubbleBaseAppId: null,
    hasBaseGameRequirementNotice: false,
    hasOwnPurchaseBox: false,
  };
  try {
    if (apiBase.startsWith('http://127.0.0.1:')) {
      const res = await fetchWithTimeout(`${apiBase}/api/apphtml?appid=${appid}&cc=${cc}`, 10000);
      if (!res.ok) return empty;
      const json = (await res.json()) as {
        subs?: number[];
        bundleIds?: number[];
        hasDemo?: boolean;
        dlcBubbleBaseAppId?: number | null;
        hasBaseGameRequirementNotice?: boolean;
        baseGameRequirementText?: string;
        hasOwnPurchaseBox?: boolean;
      };
      return {
        ok: true,
        subs: Array.isArray(json.subs) ? json.subs.filter((n) => Number.isInteger(n) && n > 0) : [],
        bundleIds: Array.isArray(json.bundleIds) ? json.bundleIds.filter((n) => Number.isInteger(n) && n > 0).slice(0, 6) : [],
        hasDemo: Boolean(json.hasDemo),
        dlcBubbleBaseAppId:
          typeof json.dlcBubbleBaseAppId === 'number' && Number.isInteger(json.dlcBubbleBaseAppId) && json.dlcBubbleBaseAppId > 0
            ? json.dlcBubbleBaseAppId
            : null,
        hasBaseGameRequirementNotice: Boolean(json.hasBaseGameRequirementNotice),
        baseGameRequirementText: typeof json.baseGameRequirementText === 'string' ? json.baseGameRequirementText : undefined,
        hasOwnPurchaseBox: Boolean(json.hasOwnPurchaseBox),
      };
    }
    const res = await fetchWithTimeout(
      `https://store.steampowered.com/app/${appid}/?cc=${cc}&l=schinese`,
      10000,
      { headers: { 'User-Agent': 'TheWYJ-Steam/1.3', Cookie: AGE_COOKIES } },
    );
    if (!res.ok) return empty;
    const html = await res.text();
    const subs = [...new Set([...html.matchAll(/name="subid"\s+value="(\d+)"/g)].map((m) => Number(m[1])))];
    const bundleIds = [...new Set([...html.matchAll(/data-ds-bundleid="(\d+)"/g)].map((m) => Number(m[1])))].slice(0, 6);
    const hasDemo = /demo_above_purchase|download_demo|Free Demo/i.test(html);
    const prereqs = extractStoreHtmlPrerequisites(html);
    return {
      ok: true,
      subs,
      bundleIds,
      hasDemo,
      dlcBubbleBaseAppId: prereqs.dlcBubbleBaseAppId,
      hasBaseGameRequirementNotice: prereqs.hasBaseGameRequirementNotice,
      baseGameRequirementText: prereqs.baseGameRequirementText,
      hasOwnPurchaseBox: prereqs.hasOwnPurchaseBox,
    };
  } catch {
    return empty;
  }
}

async function enrichGameTypedDlcWithHtml(
  dlc: ExtractedDlcInfo,
  parentAppId: number,
  region: StoreRegion,
  apiBase: string,
): Promise<ExtractedDlcInfo> {
  const effectiveType = (dlc.appType ?? dlc.type ?? '').trim().toLowerCase();
  const effectiveParent = dlc.fullgameAppId !== undefined ? dlc.fullgameAppId : dlc.parentAppId;
  if (dlc.appid === parentAppId || effectiveType !== 'game' || effectiveParent !== null) {
    return dlc;
  }
  const htmlMeta = await fetchAppHtmlMeta(dlc.appid, region, apiBase);
  if (!htmlMeta.ok) return dlc;
  return {
    ...dlc,
    htmlPrerequisiteChecked: true,
    dlcBubbleBaseAppId: htmlMeta.dlcBubbleBaseAppId,
    hasBaseGameRequirementNotice: htmlMeta.hasBaseGameRequirementNotice,
    baseGameRequirementText: htmlMeta.baseGameRequirementText,
    standalonePurchaseVerified:
      !htmlMeta.dlcBubbleBaseAppId &&
      !htmlMeta.hasBaseGameRequirementNotice &&
      htmlMeta.hasOwnPurchaseBox,
  };
}

async function fetchPackageInfo(
  subId: number,
  region: StoreRegion,
  apiBase: string,
): Promise<ExtractedPackageInfo | null> {
  const cc = MULTI_REGION_META[region].cc;
  try {
    const res = await fetchWithTimeout(
      `${apiBase}/api/packagedetails?packageids=${subId}&cc=${cc}&l=schinese`,
      7000,
    );
    if (!res.ok) return null;
    const json = (await res.json()) as Record<string, { success?: boolean; data?: Record<string, unknown> }>;
    const rec = json?.[String(subId)];
    if (!rec?.success || !rec.data) return null;
    const d = rec.data;
    const p = d.price as { currency?: string; final?: number; initial?: number; discount_percent?: number } | undefined;
    const apps = Array.isArray(d.apps)
      ? (d.apps as Array<{ id?: number | string; name?: string }>)
          .map((a) => {
            const id =
              typeof a?.id === 'number'
                ? a.id
                : typeof a?.id === 'string' && /^[1-9]\d{0,9}$/.test(a.id.trim())
                  ? Number(a.id.trim())
                  : NaN;
            if (!Number.isInteger(id) || id <= 0) return null;
            const trimmedName = typeof a?.name === 'string' ? a.name.trim() : '';
            return { id, name: trimmedName || `Steam 商品 ${id}` };
          })
          .filter((a): a is { id: number; name: string } => a !== null)
      : [];
    return {
      id: subId,
      name: typeof d.name === 'string' && d.name.trim() ? d.name.trim() : `程序包 ${subId}`,
      currency: typeof p?.currency === 'string' ? p.currency : null,
      priceMinor: typeof p?.final === 'number' && Number.isSafeInteger(p.final) && p.final >= 0 ? p.final : null,
      initialPriceMinor: typeof p?.initial === 'number' && Number.isSafeInteger(p.initial) && p.initial >= 0 ? p.initial : null,
      discountPercent: typeof p?.discount_percent === 'number' ? p.discount_percent : 0,
      apps,
    };
  } catch {
    return null;
  }
}

async function fetchBundleInfo(
  bundleId: number,
  region: StoreRegion,
  apiBase: string,
): Promise<ExtractedBundleInfo | null> {
  const cc = MULTI_REGION_META[region].cc;
  try {
    if (apiBase.startsWith('http://127.0.0.1:')) {
      const res = await fetchWithTimeout(`${apiBase}/api/bundleinfo?bundleid=${bundleId}&cc=${cc}`, 10000);
      if (!res.ok) return null;
      const json = (await res.json()) as {
        id?: number;
        title?: string;
        description?: string;
        bundleData?: RawBundleData | null;
        officialPriceMinor?: number | null;
        officialCurrency?: CurrencyCode | null;
        freeItemAppIds?: number[];
      };
      if (!json?.bundleData) return null;
      return {
        id: bundleId,
        title: typeof json.title === 'string' && json.title.trim() ? json.title.trim() : `Bundle ${bundleId}`,
        description: typeof json.description === 'string' ? json.description : undefined,
        bundleData: json.bundleData,
        officialPriceMinor:
          typeof json.officialPriceMinor === 'number' && Number.isSafeInteger(json.officialPriceMinor) && json.officialPriceMinor > 0
            ? json.officialPriceMinor
            : null,
        officialCurrency: json.officialCurrency ?? null,
        freeItemAppIds: Array.isArray(json.freeItemAppIds)
          ? json.freeItemAppIds.filter((n) => Number.isInteger(n) && n > 0)
          : undefined,
      };
    }
    const res = await fetchWithTimeout(
      `https://store.steampowered.com/bundle/${bundleId}/?cc=${cc}&l=schinese`,
      10000,
      { headers: { 'User-Agent': 'TheWYJ-Steam/1.3.3', Cookie: AGE_COOKIES } },
    );
    if (!res.ok) return null;
    const html = await res.text();
    const title = decodeHtmlEntities((html.match(/<h2 class="pageheader"[^>]*>([^<]+)<\/h2>/)?.[1] || `Bundle ${bundleId}`).trim());
    const descRaw = html.match(/class="game_area_description(?:\s+bundle_description)?"[^>]*>([\s\S]{0,1200})/)?.[1] || '';
    const description = decodeHtmlEntities(descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 500);
    const rawDataMatch = html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
    if (!rawDataMatch) return null;
    const bundleData = JSON.parse(decodeHtmlEntities(rawDataMatch)) as RawBundleData;
    const officialPriceMinor = extractBundleOfficialPriceMinor(html, bundleId);
    const officialCurrency = inferHtmlCurrency(html, region);
    const freeItemAppIds = extractBundleFreeItemAppIds(html);
    return {
      id: bundleId,
      title,
      description,
      bundleData,
      officialPriceMinor,
      officialCurrency,
      freeItemAppIds: freeItemAppIds.length > 0 ? freeItemAppIds : undefined,
    };
  } catch {
    return null;
  }
}

async function fetchSingleDlcInfo(
  dlcId: number,
  region: StoreRegion,
  apiBase: string,
): Promise<ExtractedDlcInfo | null> {
  const cc = MULTI_REGION_META[region].cc;
  const expectedCur = getExpectedCurrency(region);
  try {
    const res = await fetchWithTimeout(
      `${apiBase}/api/appdetails?appids=${dlcId}&cc=${cc}&l=schinese`,
      7000,
    );
    if (!res.ok) return null;
    const json = (await res.json()) as Record<string, { success?: boolean; data?: Record<string, unknown> }>;
    const rec = json?.[String(dlcId)];
    const sd = rec?.data;
    if (!rec?.success || !sd || sd.steam_appid !== dlcId || typeof sd.name !== 'string') return null;
    const spo = sd.price_overview as
      | { currency?: string; final?: number; initial?: number; discount_percent?: number }
      | undefined;
    const validPrice =
      spo &&
      spo.currency === expectedCur &&
      typeof spo.final === 'number' &&
      Number.isSafeInteger(spo.final) &&
      spo.final > 0;
    const dlcType = typeof sd.type === 'string' ? sd.type.trim().toLowerCase() : '';
    const sdFullgame = sd.fullgame as { appid?: number | string } | undefined;
    const rawParentId =
      typeof sdFullgame?.appid === 'number'
        ? sdFullgame.appid
        : typeof sdFullgame?.appid === 'string' && /^[1-9]\d{0,9}$/.test(sdFullgame.appid.trim())
          ? Number(sdFullgame.appid.trim())
          : NaN;
    const parentAppId =
      Number.isInteger(rawParentId) && rawParentId > 0 && rawParentId <= 4294967295
        ? rawParentId
        : null;
    const packages = Array.isArray(sd.packages)
      ? [
          ...new Set(
            (sd.packages as unknown[]).filter(
              (n): n is number =>
                typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295,
            ),
          ),
        ]
      : [];
    return {
      appid: dlcId,
      name: sd.name.trim(),
      shortDescription:
        typeof sd.short_description === 'string'
          ? sd.short_description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320)
          : undefined,
      appType: dlcType || undefined,
      fullgameAppId: parentAppId,
      isFree: sd.is_free === true,
      currency: validPrice ? expectedCur : null,
      priceMinor: validPrice ? spo!.final! : null,
      initialPriceMinor:
        validPrice && typeof spo?.initial === 'number' && Number.isSafeInteger(spo.initial)
          ? spo.initial
          : null,
      discountPercent: validPrice && typeof spo?.discount_percent === 'number' ? spo.discount_percent : 0,
      packages,
      type: dlcType,
      parentAppId,
      capturedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

interface CachedDynamicEntry {
  payload: OnDemandGamePayload;
  game?: GameRecord;
}

const CATALOG: GameRecord[] = [
  re4 as GameRecord,
  re8 as GameRecord,
  cp2077 as GameRecord,
  metro as GameRecord,
  sottr as GameRecord,
];

const CURATED_IDS = new Set(CATALOG.map((g) => g.appId));

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' https://shared.akamai.steamstatic.com https://shared.cloudflare.steamstatic.com data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';",
};

function applyHeaders(response: Response, previewMode: boolean, extra: Record<string, string> = {}): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  if (previewMode) headers.set('X-Robots-Tag', 'noindex, nofollow');
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(body: unknown, status: number, previewMode: boolean, cacheControl: string): Response {
  return applyHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': cacheControl,
      },
    }),
    previewMode,
  );
}

function parseRegion(raw: string | null): StoreRegion {
  const up = raw?.toUpperCase() ?? '';
  return isSupportedRegion(up) ? up : 'CN';
}

function getExpectedCurrency(region: StoreRegion): CurrencyCode {
  return MULTI_REGION_META[region].currency;
}

interface SearchHit {
  appid: number;
  name: string;
  nameZh?: string | null;
  type: string;
  source: 'curated' | 'index' | 'live';
  reason: string;
  releaseYear?: number | null;
  priceMinor?: number | null;
  currency?: CurrencyCode | null;
  score: number;
}

async function getMetaMap(db?: D1Database): Promise<Record<string, string>> {
  if (!db) return {};
  try {
    const res = await db.prepare('SELECT key, value FROM catalog_meta').all<{ key: string; value: string }>();
    const map: Record<string, string> = {};
    for (const row of res.results ?? []) map[row.key] = row.value;
    return map;
  } catch {
    return {};
  }
}

async function getCuratedWithOverrides(
  game: GameRecord,
  db?: D1Database,
): Promise<GameRecord> {
  if (!db) return game;
  try {
    const meta = await getMetaMap(db);
    const activePriceVersion = meta.active_price_version;
    if (!activePriceVersion) return game;
    const rows = await db
      .prepare('SELECT offer_id, region, currency, price_minor, initial_minor, discount_percent, fetched_at, valid_until, promo_ends_at, source_url FROM price_overrides WHERE version = ? AND appid = ?')
      .bind(activePriceVersion, game.appId)
      .all<{
        offer_id: string;
        region: StoreRegion;
        currency: CurrencyCode;
        price_minor: number;
        initial_minor: number | null;
        discount_percent: number | null;
        fetched_at: string;
        valid_until: string;
        promo_ends_at: string | null;
        source_url: string;
      }>();
    if (!rows.results?.length) return game;
    const cloned = structuredClone(game);
    const nowMs = Date.now();
    for (const r of rows.results) {
      const validUntilMs = Date.parse(r.valid_until);
      if (!Number.isFinite(validUntilMs) || validUntilMs <= nowMs) continue;
      if (!Number.isSafeInteger(r.price_minor) || r.price_minor < 0) continue;
      if (r.currency !== getExpectedCurrency(r.region)) continue;
      const offer = cloned.offers.find((o) => o.id === r.offer_id);
      if (!offer || !offer.prices[r.region]) continue;
      offer.prices[r.region] = {
        ...offer.prices[r.region]!,
        priceMinor: r.price_minor,
        initialPriceMinor: r.initial_minor ?? offer.prices[r.region]!.initialPriceMinor,
        discountPercent: r.discount_percent ?? offer.prices[r.region]!.discountPercent,
        fetchedAt: r.fetched_at,
        validUntil: r.valid_until,
        promoEndsAt: r.promo_ends_at ?? offer.prices[r.region]!.promoEndsAt,
        sourceUrl: r.source_url,
      };
    }
    return cloned;
  } catch {
    return game;
  }
}

async function liveStoreSearch(
  query: string,
  region: StoreRegion,
  env: Env,
  previewMode: boolean,
): Promise<{ hits: SearchHit[]; cached: boolean; failed?: boolean }> {
  const db = env.DB;
  const qNorm = normalizeSearchKey(query);
  const expectedCur = getExpectedCurrency(region);
  const cacheKey = `${region}:schinese:${qNorm}`;
  const nowMs = Date.now();

  if (db) {
    try {
      const row = await db
        .prepare('SELECT payload_json, expires_at FROM search_cache WHERE cache_key = ?')
        .bind(cacheKey)
        .first<{ payload_json: string; expires_at: number }>();
      if (row && Number.isFinite(row.expires_at) && row.expires_at > nowMs) {
        const parsedHits = JSON.parse(row.payload_json) as unknown;
        if (Array.isArray(parsedHits)) {
          const validHits = (parsedHits as SearchHit[]).filter(
            (h) =>
              h &&
              Number.isInteger(h.appid) &&
              h.appid > 0 &&
              typeof h.name === 'string' &&
              (h.currency === null || h.currency === undefined || h.currency === expectedCur),
          );
          return { hits: validHits, cached: true };
        }
      }
    } catch {
      // Proceed to origin if cache read or JSON parse fails
    }
  }

  try {
    const apiBase = getStoreApiBase(env, previewMode);
    const url = new URL(`${apiBase}/api/storesearch`);
    url.searchParams.set('term', qNorm.slice(0, 100));
    url.searchParams.set('l', 'schinese');
    url.searchParams.set('cc', MULTI_REGION_META[region].cc);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let res: Response;
    try {
      res = await fetch(url, { redirect: 'manual', signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { hits: [], cached: false, failed: true };
    const json = (await res.json()) as {
      items?: Array<{
        id: number;
        name: string;
        type?: string;
        price?: { currency?: string; final?: number };
      }>;
    };
    const hits: SearchHit[] = (json.items ?? [])
      .filter((it) => Number.isInteger(it.id) && it.id > 0 && typeof it.name === 'string')
      .slice(0, 10)
      .map((it, idx) => ({
        appid: it.id,
        name: it.name,
        type: it.type || 'app',
        source: CURATED_IDS.has(it.id) ? 'curated' : 'live',
        reason: CURATED_IDS.has(it.id) ? '已核实' : 'Steam 实时检索',
        priceMinor:
          it.price && it.price.currency === expectedCur && Number.isSafeInteger(it.price.final) && it.price.final! > 0
            ? it.price.final!
            : null,
        currency: it.price?.currency === expectedCur ? expectedCur : null,
        score: 300 - idx * 5,
      }));

    if (db) {
      try {
        await db
          .prepare('INSERT OR REPLACE INTO search_cache (cache_key, query_norm, region, payload_json, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(cacheKey, qNorm, region, JSON.stringify(hits), nowMs, nowMs + 15 * 60 * 1000)
          .run();
      } catch {
        // Ignore cache write errors
      }
    }
    return { hits, cached: false };
  } catch {
    return { hits: [], cached: false, failed: true };
  }
}

async function handleApiSearch(request: Request, env: Env, previewMode: boolean): Promise<Response> {
  const url = new URL(request.url);
  const rawQ = url.searchParams.get('q') ?? '';
  const region = parseRegion(url.searchParams.get('region'));
  const liveEnabled = env.LIVE_STORE_ENABLED === 'true';

  if (!rawQ.trim()) {
    const meta = await getMetaMap(env.DB);
    return jsonResponse(
      { results: [], source: 'empty', cached: true, totalIndexed: Number(meta.searchable_count || 0) },
      200,
      previewMode,
      'public, max-age=120',
    );
  }

  const parsed = resolveInput(rawQ);
  if (!parsed) {
    return jsonResponse(
      {
        error: 'invalid_input',
        invalidReason: '仅支持游戏名、数字 AppID 或 store.steampowered.com 的商品链接。',
        results: [],
      },
      400,
      previewMode,
      'no-store',
    );
  }

  if (parsed.kind === 'app' || parsed.kind === 'sub' || parsed.kind === 'bundle') {
    const curated = parsed.kind === 'app' ? CATALOG.find((g) => g.appId === parsed.id) : undefined;
    const directHits: SearchHit[] = [];
    if (curated) {
      const baseOffer = curated.offers.find((o) => o.isEditionPreset) ?? curated.offers[0];
      const snap = baseOffer?.prices[region];
      directHits.push({
        appid: curated.appId,
        name: curated.nameEn,
        nameZh: curated.nameZh,
        type: 'game',
        source: 'curated',
        reason: `AppID ${curated.appId} · 已核实`,
        priceMinor: snap?.priceMinor ?? null,
        currency: snap?.currency ?? null,
        score: 1000,
      });
    } else if (parsed.kind === 'app') {
      // Check if it's a DLC inside a curated game
      const parentGame = CATALOG.find((g) => g.entitlements.some((e) => e.appId === parsed.id));
      if (parentGame) {
        directHits.push({
          appid: parentGame.appId,
          name: parentGame.nameEn,
          nameZh: parentGame.nameZh,
          type: 'game',
          source: 'curated',
          reason: `包含 DLC AppID ${parsed.id}`,
          score: 980,
        });
      }
      // Ambiguous pure numeric input (e.g., "2077", "4"): ALSO search curated titles/aliases and D1 catalog titles!
      const normalizedDigits = rawQ.normalize('NFKC').trim();
      if (/^\d+$/.test(normalizedDigits)) {
        const numText = normalizedDigits;
        const seen = new Set(directHits.map((h) => h.appid));
        for (const game of CATALOG) {
          if (seen.has(game.appId)) continue;
          const hit = matchCuratedGame(game, numText);
          if (hit) {
            const baseOffer = game.offers.find((o) => o.isEditionPreset) ?? game.offers[0];
            const snap = baseOffer?.prices[region];
            directHits.push({
              appid: game.appId,
              name: game.nameEn,
              nameZh: game.nameZh,
              type: 'game',
              source: 'curated',
              reason: `${hit.reason} · 已核实`,
              priceMinor: snap?.priceMinor ?? null,
              currency: snap?.currency ?? null,
              score: Math.min(hit.score, 920),
            });
            seen.add(game.appId);
          }
        }
        const meta = await getMetaMap(env.DB);
        if (env.DB && meta.active_version) {
          try {
            // Exact AppID point lookup FIRST so high-frequency numeric substrings can never evict the real AppID
            const exactRow = await env.DB
              .prepare(
                `SELECT appid, name, name_zh, app_type, release_year, status
                 FROM catalog_apps
                 WHERE version = ? AND appid = ?
                 LIMIT 1`,
              )
              .bind(meta.active_version, parsed.id)
              .first<{ appid: number; name: string; name_zh: string | null; app_type: string; release_year: number | null; status: string }>();
            if (exactRow && !seen.has(exactRow.appid)) {
              directHits.push({
                appid: exactRow.appid,
                name: exactRow.name,
                nameZh: exactRow.name_zh,
                type: exactRow.app_type,
                source: exactRow.status === 'curated' ? 'curated' : 'index',
                reason: `AppID ${exactRow.appid}`,
                releaseYear: exactRow.release_year,
                score: 950,
              });
              seen.add(exactRow.appid);
            }

            const query = buildCatalogSubstringQuery(meta.active_version, meta.fts_version, numText, 10);
            const rows = await env.DB
              .prepare(query.sql)
              .bind(...query.params)
              .all<{ appid: number; name: string; name_zh: string | null; app_type: string; release_year: number | null; status: string }>();
            for (const r of rows.results ?? []) {
              if (seen.has(r.appid)) continue;
              const nName = normalizeSearchKey(r.name);
              const nZh = r.name_zh ? normalizeSearchKey(r.name_zh) : '';
              const boundaryOk =
                hasNumericTokenBoundary(nName, numText) ||
                hasNumericTokenBoundary(nZh, numText);
              directHits.push({
                appid: r.appid,
                name: r.name,
                nameZh: r.name_zh,
                type: r.app_type,
                source: r.status === 'curated' ? 'curated' : 'index',
                reason: `目录标题含「${numText}」`,
                releaseYear: r.release_year,
                score: boundaryOk ? 620 : 540,
              });
              seen.add(r.appid);
            }
          } catch {
            // ignore
          }
        }
      }
      directHits.sort((a, b) => b.score - a.score || a.appid - b.appid);
    }

    return jsonResponse(
      {
        directInput: {
          kind: parsed.kind,
          id: parsed.id,
          canonicalUrl: `https://store.steampowered.com/${parsed.kind}/${parsed.id}/`,
          curated: Boolean(curated),
        },
        results: directHits.slice(0, 15),
        source: 'direct',
        cached: false,
      },
      200,
      previewMode,
      'public, max-age=120',
    );
  }

  const rawTrimmed = rawQ.trim();
  const qNorm = parsed.kind === 'text' ? parsed.query : '';
  // Check compact key on the RAW query before resolveInput's NFKC so "™" is treated as a symbol, not "tm"
  const qCompact = normalizeCompactKey(rawTrimmed);
  const meta = await getMetaMap(env.DB);
  const activeVersion = meta.active_version;
  const totalIndexed = Number(meta.searchable_count || CATALOG.length);

  // Pure punctuation/symbol queries must NOT trigger D1 LIKE scans or live upstream calls
  if (!qCompact) {
    return jsonResponse(
      {
        query: qNorm,
        region,
        results: [],
        source: 'local_index',
        cached: false,
        totalIndexed,
      },
      200,
      previewMode,
      'public, max-age=60',
    );
  }

  const hitMap = new Map<number, SearchHit>();

  // 1) Curated games (pass rawTrimmed so matchCuratedGame strips trademark symbols before NFKC)
  for (const game of CATALOG) {
    const hit = matchCuratedGame(game, rawTrimmed);
    if (hit) {
      const baseOffer = game.offers.find((o) => o.isEditionPreset) ?? game.offers[0];
      const snap = baseOffer?.prices[region];
      hitMap.set(game.appId, {
        appid: game.appId,
        name: game.nameEn,
        nameZh: game.nameZh,
        type: 'game',
        source: 'curated',
        reason: hit.reason.includes('AppID') || hit.reason.includes('DLC') ? hit.reason : `${hit.reason} · 已核实`,
        priceMinor: snap?.priceMinor ?? null,
        currency: snap?.currency ?? null,
        score: hit.score,
      });
    }
  }

  // 2) Local D1 versioned directory index: exact/prefix pass first (avoids missing top hits behind LIMIT 20),
  //    then escaped substring fallback only if fewer than 20 rows returned.
  if (env.DB && activeVersion) {
    type CatalogRow = {
      appid: number;
      name: string;
      name_zh: string | null;
      aliases: string | null;
      app_type: string;
      release_year: number | null;
      status: string;
    };
    const appendRows = (rows: CatalogRow[]) => {
      for (const r of rows) {
        if (hitMap.has(r.appid)) continue;
        const nName = normalizeSearchKey(r.name);
        const nZh = r.name_zh ? normalizeSearchKey(r.name_zh) : '';
        const cName = normalizeCompactKey(r.name);
        const cZh = r.name_zh ? normalizeCompactKey(r.name_zh) : '';
        const isExact = nName === qNorm || nZh === qNorm || cName === qCompact || cZh === qCompact;
        const isPrefix = nName.startsWith(qNorm) || nZh.startsWith(qNorm) || cName.startsWith(qCompact) || cZh.startsWith(qCompact);
        const boundaryOk =
          isExact ||
          hasNumericTokenBoundary(nName, qNorm) ||
          hasNumericTokenBoundary(nZh, qNorm) ||
          hasNumericTokenBoundary(cName, qCompact) ||
          hasNumericTokenBoundary(cZh, qCompact);
        hitMap.set(r.appid, {
          appid: r.appid,
          name: r.name,
          nameZh: r.name_zh,
          type: r.app_type,
          source: r.status === 'curated' ? 'curated' : 'index',
          reason: isExact ? '目录精确匹配 · 按需查详情' : '目录命中 · 按需查详情',
          releaseYear: r.release_year,
          score: isExact ? 600 : isPrefix ? (boundaryOk ? 530 : 490) : boundaryOk ? 440 : 400,
        });
      }
    };

    try {
      // 2a) Split-column exact point lookups (hits idx_catalog_apps_norm / idx_catalog_apps_zh directly,
      //     guaranteeing exact matches are never evicted by LIMIT 20 of same-prefix titles)
      const exactNormQ = buildCatalogExactQuery(activeVersion, 'name_norm', qNorm, 20);
      const exactZhQ = buildCatalogExactQuery(activeVersion, 'name_zh', qNorm, 20);
      const [exactNormRes, exactZhRes] = await Promise.all([
        env.DB.prepare(exactNormQ.sql).bind(...exactNormQ.params).all<CatalogRow>(),
        env.DB.prepare(exactZhQ.sql).bind(...exactZhQ.params).all<CatalogRow>(),
      ]);
      const exactRows = [...(exactNormRes.results ?? []), ...(exactZhRes.results ?? [])];
      appendRows(exactRows);

      // 2b) Split-column BINARY range prefix scans (hits idx_catalog_apps_norm / idx_catalog_apps_zh
      //     with >= prefix AND < upperBound, stopping after LIMIT 20 without temp B-tree sort)
      let dirHitCount = new Set(exactRows.map((r) => r.appid)).size;
      if (dirHitCount < 20) {
        const prefixNormQ = buildCatalogPrefixQuery(activeVersion, 'name_norm', qNorm, 20);
        const prefixZhQ = buildCatalogPrefixQuery(activeVersion, 'name_zh', qNorm, 20);
        const [prefixNormRes, prefixZhRes] = await Promise.all([
          env.DB.prepare(prefixNormQ.sql).bind(...prefixNormQ.params).all<CatalogRow>(),
          env.DB.prepare(prefixZhQ.sql).bind(...prefixZhQ.params).all<CatalogRow>(),
        ]);
        const prefixRows = [...(prefixNormRes.results ?? []), ...(prefixZhRes.results ?? [])];
        appendRows(prefixRows);
        dirHitCount = new Set([...exactRows, ...prefixRows].map((r) => r.appid)).size;
      }

      // 2c) Escaped substring & alias fallback ONLY when exact+prefix yielded < 20 distinct rows
      if (dirHitCount < 20) {
        const query = buildCatalogSubstringQuery(activeVersion, meta.fts_version, qNorm, 20);
        const subRes = await env.DB
          .prepare(query.sql)
          .bind(...query.params)
          .all<CatalogRow>();
        appendRows(subRes.results ?? []);
      }
    } catch {
      // Fall through cleanly if D1 not yet migrated
    }
  }

  // 3) Live Steam Store search fallback when local results are sparse
  let liveCached = false;
  let usedLive = false;
  let liveFailed = false;
  if (liveEnabled && hitMap.size < 5) {
    const live = await liveStoreSearch(qNorm, region, env, previewMode);
    usedLive = true;
    liveCached = live.cached;
    liveFailed = Boolean(live.failed);
    for (const lh of live.hits) {
      if (!hitMap.has(lh.appid)) hitMap.set(lh.appid, lh);
    }
  }

  const results = [...hitMap.values()]
    .sort((a, b) => b.score - a.score || a.appid - b.appid)
    .slice(0, 15);

  return jsonResponse(
    {
      query: qNorm,
      region,
      results,
      source: usedLive ? (liveCached ? 'live_cache' : 'hybrid_live') : 'local_index',
      cached: liveCached,
      totalIndexed,
    },
    200,
    previewMode,
    liveFailed ? 'no-store' : 'public, max-age=60',
  );
}

async function handleApiHistory(
  appId: number,
  region: StoreRegion,
  env: Env,
  previewMode: boolean,
): Promise<Response> {
  const expectedCur = getExpectedCurrency(region);
  const summaries: OfferHistorySummary[] = [];
  let fromDb = false;

  if (env.DB) {
    try {
      // BUG-15 fix: Read authoritative lifetime stats from `price_history_stats` FIRST so LIMIT 200
      // on recent points NEVER truncates true tracking_started_at, low_price_minor, high_price_minor, or sample_count!
      const [statsRes, rows] = await Promise.all([
        env.DB
          .prepare(
            `SELECT offer_id, region, appid, currency, tracking_started_at, low_price_minor, low_recorded_at,
                    high_price_minor, latest_price_minor, latest_recorded_at, latest_discount_percent, sample_count, promo_change_count
             FROM price_history_stats
             WHERE appid = ? AND region = ?`,
          )
          .bind(appId, region)
          .all<{
            offer_id: string;
            region: StoreRegion;
            appid: number;
            currency: CurrencyCode;
            tracking_started_at: string;
            low_price_minor: number;
            low_recorded_at: string;
            high_price_minor: number;
            latest_price_minor: number;
            latest_recorded_at: string;
            latest_discount_percent: number;
            sample_count: number;
            promo_change_count: number;
          }>(),
        env.DB
          .prepare(
            `SELECT appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, promo_ends_at, source_url, source_kind, is_estimated, captured_at
             FROM price_snapshots
             WHERE appid = ? AND region = ? AND is_estimated = 0
             ORDER BY captured_at DESC
             LIMIT 200`,
          )
          .bind(appId, region)
          .all<{
            appid: number;
            offer_id: string;
            region: StoreRegion;
            currency: CurrencyCode;
            price_minor: number;
            initial_minor: number | null;
            discount_percent: number;
            promo_ends_at: string | null;
            source_url: string;
            source_kind: 'steam_live' | 'curated' | 'cron';
            is_estimated: number;
            captured_at: string;
          }>(),
      ]);

      const grouped = new Map<string, PriceSnapshotPoint[]>();
      for (const r of rows.results ?? []) {
        if (r.currency !== expectedCur) continue;
        const list = grouped.get(r.offer_id) ?? [];
        list.push({
          appid: r.appid,
          offerId: r.offer_id,
          region: r.region,
          currency: r.currency,
          priceMinor: r.price_minor,
          initialMinor: r.initial_minor,
          discountPercent: r.discount_percent,
          promoEndsAt: r.promo_ends_at,
          sourceUrl: r.source_url,
          sourceKind: r.source_kind,
          isEstimated: r.is_estimated === 1,
          capturedAt: r.captured_at,
        });
        grouped.set(r.offer_id, list);
      }

      const statsByOffer = new Map<string, NonNullable<typeof statsRes.results>[number]>();
      for (const st of statsRes.results ?? []) {
        if (st.currency !== expectedCur) continue;
        statsByOffer.set(st.offer_id, st);
      }

      const allOfferIds = new Set<string>([...statsByOffer.keys(), ...grouped.keys()]);
      if (allOfferIds.size > 0) {
        fromDb = true;
        for (const offerId of allOfferIds) {
          const st = statsByOffer.get(offerId);
          const recentList = grouped.get(offerId) ?? [];
          const recentSummary = recentList.length > 0 ? computeOfferHistorySummary(recentList, region, expectedCur) : null;
          if (st) {
            summaries.push({
              appid: st.appid,
              offerId: st.offer_id,
              region,
              currency: expectedCur,
              lowScope: 'since_tracking_started',
              trackingStartedAt: st.tracking_started_at,
              lowPriceMinor: st.low_price_minor,
              lowRecordedAt: st.low_recorded_at,
              highPriceMinor: st.high_price_minor,
              latestPriceMinor: st.latest_price_minor,
              latestRecordedAt: st.latest_recorded_at,
              latestDiscountPercent: st.latest_discount_percent,
              isAtTrackedLow: st.latest_price_minor === st.low_price_minor,
              sampleCount: st.sample_count,
              promoChanges: recentSummary?.promoChanges ?? [],
              recentPoints: recentSummary?.recentPoints ?? [],
            });
          } else if (recentSummary) {
            summaries.push(recentSummary);
          }
        }
      }
    } catch {
      // Migration 0002 may not be applied yet; fall back cleanly to curated single snapshot
    }
  }

  // Fallback: emit ONLY the current curated verified snapshot (NEVER fabricate historical dips!)
  if (!fromDb) {
    const curated = CATALOG.find((g) => g.appId === appId);
    if (curated) {
      for (const offer of curated.offers) {
        const snap = offer.prices[region];
        if (!snap || snap.priceMinor === null || snap.isEstimated || snap.currency !== expectedCur) continue;
        const s = computeOfferHistorySummary(
          [
            {
              appid: curated.appId,
              offerId: offer.id,
              region,
              currency: expectedCur,
              priceMinor: snap.priceMinor,
              initialMinor: snap.initialPriceMinor ?? null,
              discountPercent: snap.discountPercent ?? 0,
              promoEndsAt: snap.promoEndsAt ?? null,
              sourceUrl: snap.sourceUrl,
              sourceKind: 'curated',
              isEstimated: false,
              capturedAt: snap.fetchedAt,
            },
          ],
          region,
          expectedCur,
        );
        if (s) summaries.push(s);
      }
    }
  }

  return jsonResponse(
    {
      appid: appId,
      region,
      currency: expectedCur,
      lowScope: 'since_tracking_started',
      source: fromDb ? 'd1_snapshots' : 'curated_single_snapshot',
      note: fromDb
        ? '仅代表本站自各商品记录起点以来观测到的最低价，并非 Steam 全历史最低价。'
        : '当前仅含已核验的当期快照，尚未累积历史趋势；绝不冒充 Steam 全历史最低价。',
      summaries,
    },
    200,
    previewMode,
    'public, max-age=180',
  );
}

async function handleApiGameDetail(
  appid: number,
  region: StoreRegion,
  env: Env,
  previewMode: boolean,
): Promise<Response> {
  // 1) Curated 5 verified games
  const curated = CATALOG.find((g) => g.appId === appid);
  if (curated) {
    const merged = await getCuratedWithOverrides(curated, env.DB);
    return jsonResponse(
      { mode: 'curated', game: merged, cache: 'hit', cacheLayer: 'static' },
      200,
      previewMode,
      'public, max-age=180',
    );
  }

  // 2) Persistent D1 cache check for ANY Steam game on Earth
  const lang = 'schinese';
  const cacheKey = `${region}:${lang}:${appid}:${DATA_VERSION}`;
  const nowMs = Date.now();
  if (env.DB) {
    try {
      const row = await env.DB
        .prepare('SELECT payload_json, expires_at, status FROM game_cache WHERE cache_key = ?')
        .bind(cacheKey)
        .first<{ payload_json: string; expires_at: number; status: string }>();
      if (row && Number.isFinite(row.expires_at) && row.expires_at > nowMs) {
        const rawParsed = JSON.parse(row.payload_json) as OnDemandGamePayload | CachedDynamicEntry;
        const entry: CachedDynamicEntry = 'payload' in rawParsed ? rawParsed : { payload: rawParsed };
        const parsed = entry.payload;
        const httpStatus =
          parsed.status === 'not_found' ? 404 : parsed.status === 'rate_limited' ? 429 : parsed.status === 'upstream_error' || parsed.status === 'disabled' ? 503 : 200;
        return jsonResponse(
          {
            mode: 'on_demand',
            payload: { ...parsed, cache: 'hit', cacheLayer: 'd1' },
            ...(entry.game ? { game: entry.game } : {}),
          },
          httpStatus,
          previewMode,
          'public, max-age=60',
        );
      }
    } catch {
      // Proceed to origin lookup
    }
  }

  // 3) On-demand live Steam lookup via module-level singleton (coalescing + hot cache + circuit breaker)
  const apiBase = getStoreApiBase(env, previewMode);
  const lookup = getSteamLookup(env.LIVE_STORE_ENABLED === 'true', apiBase);
  const payload = await lookup.lookup(String(appid), region, lang);

  // 4) V1.3: Synthesize full GameRecord for exact solver compatibility when status === 'ok'
  let synthesizedGame: GameRecord | undefined;
  if (payload.status === 'ok' && env.LIVE_STORE_ENABLED === 'true' && payload.title) {
    const htmlMeta = await fetchAppHtmlMeta(appid, region, apiBase);
    const patchExtraSubs = VERIFIED_GAME_PATCHES[appid]?.extraPackageIds ?? [];
    const mergedSubIds = [
      ...new Set([...(payload.packages ?? []), ...htmlMeta.subs, ...patchExtraSubs]),
    ].slice(0, 10);

    const [pkgResults, bunResults] = await Promise.all([
      Promise.all(mergedSubIds.map((subId) => fetchPackageInfo(subId, region, apiBase))),
      Promise.all(htmlMeta.bundleIds.slice(0, 6).map((bId) => fetchBundleInfo(bId, region, apiBase))),
    ]);

    const packages = pkgResults.filter((p): p is ExtractedPackageInfo => p !== null);
    const bundles = bunResults.filter((b): b is ExtractedBundleInfo => b !== null);
    const allDlcIds = (payload.dlcItems ?? []).map((d) => d.appid);
    const rawLoadedDlcs: ExtractedDlcInfo[] = (payload.dlcItems ?? [])
      .filter((d) => d.status !== 'deferred' && !d.name.startsWith('DLC '))
      .map((d) => ({
        appid: d.appid,
        name: d.name,
        shortDescription: d.shortDescription,
        appType: d.type,
        fullgameAppId: d.parentAppId,
        isFree: d.isFree,
        currency: d.currency,
        priceMinor: d.priceMinor,
        initialPriceMinor: d.initialPriceMinor,
        discountPercent: d.discountPercent,
        packages: d.packages ?? [],
      }));
    const loadedDlcs = await Promise.all(
      rawLoadedDlcs.map((d) => enrichGameTypedDlcWithHtml(d, appid, region, apiBase)),
    );

    // Lookup app_type & real names from our 211k local D1 catalog BEFORE building GameRecord!
    // Zero extra Steam calls; distinguishes true cross-game collections ('game') from single-game DLCs ('dlc').
    const itemAppMeta: Record<number, CatalogItemMeta> = {};
    if (env.DB) {
      const candidateIds = new Set<number>([appid]); // include base appId for English title disambiguation!
      for (const p of packages) for (const a of p.apps) if (a.id !== appid) candidateIds.add(a.id);
      for (const b of bundles) {
        for (const it of b.bundleData?.m_rgItems ?? []) {
          for (const aId of it.m_rgIncludedAppIDs ?? []) if (aId !== appid) candidateIds.add(aId);
        }
      }
      const lookupIds = [...candidateIds].slice(0, 100);
      if (lookupIds.length > 0) {
        try {
          const meta = await getMetaMap(env.DB);
          if (meta.active_version) {
            const placeholders = lookupIds.map(() => '?').join(',');
            const rows = await env.DB
              .prepare(`SELECT appid, name, name_zh, app_type FROM catalog_apps WHERE version = ? AND appid IN (${placeholders})`)
              .bind(meta.active_version, ...lookupIds)
              .all<{ appid: number; name: string; name_zh: string | null; app_type: string }>();
            for (const r of rows.results ?? []) {
              itemAppMeta[r.appid] = {
                // Keep English `name` for base appId bilingual DLC matching; prefer Chinese for sibling display names
                name: r.appid === appid ? r.name : (r.name_zh || r.name),
                appType: (r.app_type || '').toLowerCase(),
              };
            }
          }
        } catch {
          // Proceed cleanly without catalog metadata
        }
      }
    }

    synthesizedGame = buildDynamicGameRecord({
      appId: appid,
      name: payload.title,
      region,
      headerImage: payload.headerImage || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
      shortDescription: payload.shortDescription,
      developers: payload.developers,
      publishers: payload.publishers,
      releaseDate: payload.releaseDate,
      isFreeApp: Boolean(payload.isFree),
      hasDemo: htmlMeta.hasDemo,
      packages,
      bundles,
      allDlcIds,
      loadedDlcs,
      itemAppMeta,
      nowIso: new Date(payload.observedAt).toISOString(),
    });
  }

  // Persist to D1 cross-restart cache (never cache disabled error if env might toggle)
  if (env.DB && payload.status !== 'disabled') {
    try {
      const cacheEntry: CachedDynamicEntry = synthesizedGame ? { payload, game: synthesizedGame } : { payload };
      await env.DB
        .prepare('INSERT OR REPLACE INTO game_cache (cache_key, appid, region, lang, data_version, status, payload_json, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(cacheKey, appid, region, lang, DATA_VERSION, payload.status, JSON.stringify(cacheEntry), payload.observedAt, payload.expiresAt)
        .run();

      // BUG-15 fix: Record confirmed non-estimated prices for dynamic games into price_snapshots & price_history_stats
      if (synthesizedGame) {
        const expectedCur = getExpectedCurrency(region);
        const recordable = synthesizedGame.offers
          .filter((o) => {
            const snap = o.prices[region];
            return Boolean(
              snap &&
                snap.purchasable &&
                !snap.isEstimated &&
                snap.currency === expectedCur &&
                typeof snap.priceMinor === 'number' &&
                Number.isSafeInteger(snap.priceMinor) &&
                snap.priceMinor >= 0,
            );
          })
          .slice(0, 6);
        for (const o of recordable) {
          const snap = o.prices[region]!;
          await recordPriceSnapshotToD1(env.DB, {
            appid,
            offerId: o.id,
            region,
            currency: expectedCur,
            priceMinor: snap.priceMinor!,
            initialMinor: snap.initialPriceMinor ?? null,
            discountPercent: snap.discountPercent ?? 0,
            promoEndsAt: snap.promoEndsAt ?? null,
            sourceUrl: snap.sourceUrl,
            sourceKind: 'steam_live',
            isEstimated: false,
            capturedAt: snap.fetchedAt,
          });
        }
      }

      // Add newly discovered game to bounded candidate review queue
      if (payload.status === 'ok' && payload.title) {
        const cntRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM candidate_queue').first<{ c: number }>();
        if ((cntRow?.c ?? 0) < 5000) {
          await env.DB
            .prepare(
              `INSERT INTO candidate_queue (appid, discovered_name, source, query_count, status, first_seen_at, last_seen_at)
               VALUES (?, ?, 'on_demand', 1, 'pending', ?, ?)
               ON CONFLICT(appid) DO UPDATE SET query_count = query_count + 1, last_seen_at = excluded.last_seen_at`,
            )
            .bind(appid, payload.title, nowMs, nowMs)
            .run();
        }
      }
    } catch {
      // Ignore cache persistence errors
    }
  }

  const httpStatus =
    payload.status === 'not_found'
      ? 404
      : payload.status === 'rate_limited'
        ? 429
        : payload.status === 'upstream_error' || payload.status === 'disabled'
          ? 503
          : 200;

  return jsonResponse(
    {
      mode: 'on_demand',
      payload: { ...payload, cache: 'miss', cacheLayer: 'origin' },
      ...(synthesizedGame ? { game: synthesizedGame } : {}),
    },
    httpStatus,
    previewMode,
    payload.status === 'ok' || payload.status === 'dlc' ? 'public, max-age=120' : 'no-store',
  );
}

async function handleApiInventory(
  request: Request,
  env: Env,
  previewMode: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  const rawInput = url.searchParams.get('input') ?? '';
  const parsed = parseSteamProfileInput(rawInput);

  if (parsed.kind === 'invalid') {
    return jsonResponse(
      {
        status: 'invalid_input',
        message: parsed.reason,
        dlcOwnershipAvailable: false,
        games: [],
      },
      400,
      previewMode,
      'no-store',
    );
  }

  const apiKey = env.STEAM_WEB_API_KEY?.trim();
  if (!apiKey) {
    return jsonResponse(
      {
        status: 'missing_api_key',
        kind: parsed.kind,
        ...(parsed.kind === 'steamid64' ? { steamId64: parsed.steamId64 } : { vanity: parsed.vanity }),
        dlcOwnershipAvailable: false,
        dlcLimitationNote:
          'Steam 公开 Web API（GetOwnedGames）不返回 DLC 所有权；且本工具不索取密码、Cookie 或登录令牌。所有导入游戏的 DLC 将标记为「未知」，由你手动确认。',
        message:
          '当前服务未配置 STEAM_WEB_API_KEY，无法在线查询公开库存。请使用下方零密钥的「批量 AppID / JSON 导入」（无需登录、仅保存在本机）。',
        games: [],
      },
      200,
      previewMode,
      'no-store',
    );
  }

  // BUG-14 fix: Per-IP rate limiting + short-TTL memory cache + in-flight coalescing on /api/inventory
  const nowMs = Date.now();
  const clientIp =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const invCacheKey = parsed.kind === 'steamid64' ? `sid:${parsed.steamId64}` : `vanity:${parsed.vanity.toLowerCase()}`;
  const cachedInv = INVENTORY_CACHE.get(invCacheKey);
  if (cachedInv && cachedInv.expiresAt > nowMs) {
    return jsonResponse(cachedInv.body, cachedInv.status, previewMode, 'private, max-age=120');
  }
  if (!checkInventoryRateLimit(clientIp, nowMs)) {
    return jsonResponse(
      {
        status: 'rate_limited',
        message: '库存查询过于频繁，请 1 分钟后再试或改用本地批量 AppID 导入。',
        dlcOwnershipAvailable: false,
        games: [],
      },
      429,
      previewMode,
      'no-store',
    );
  }

  let pendingReq = INVENTORY_PENDING.get(invCacheKey);
  if (!pendingReq) {
    pendingReq = (async (): Promise<{ status: number; body: unknown }> => {
      let steamId64 = parsed.kind === 'steamid64' ? parsed.steamId64 : '';
      const headers = { 'x-webapi-key': apiKey };

      if (parsed.kind === 'vanity') {
        try {
          const resolveUrl = new URL('https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/');
          resolveUrl.searchParams.set('vanityurl', parsed.vanity);
          const res = await fetchWithTimeout(resolveUrl, 8000, { headers });
          if (!res.ok) {
            return {
              status: 502,
              body: {
                status: 'upstream_error',
                message: `Steam 个人资料解析接口返回 HTTP ${res.status}，请稍后重试或改用 SteamID64。`,
                dlcOwnershipAvailable: false,
                games: [],
              },
            };
          }
          const json = (await res.json()) as { response?: { success?: number; steamid?: string } };
          if (json.response?.success !== 1 || !json.response.steamid || !/^\d{17}$/.test(json.response.steamid)) {
            return {
              status: 404,
              body: {
                status: 'not_found',
                message: '未能通过该自定义链接找到对应的 SteamID64，请核对链接或直接输入 17 位 SteamID64。',
                dlcOwnershipAvailable: false,
                games: [],
              },
            };
          }
          steamId64 = json.response.steamid;
        } catch {
          return {
            status: 503,
            body: {
              status: 'upstream_error',
              message: '连接 Steam 接口超时或失败，请稍后重试或使用批量 AppID 导入。',
              dlcOwnershipAvailable: false,
              games: [],
            },
          };
        }
      }

      try {
        const ownedUrl = new URL('https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/');
        ownedUrl.searchParams.set('steamid', steamId64);
        ownedUrl.searchParams.set('include_appinfo', '1');
        ownedUrl.searchParams.set('include_played_free_games', '1');
        ownedUrl.searchParams.set('format', 'json');
        const res = await fetchWithTimeout(ownedUrl, 9000, { headers });
        if (res.status === 429) {
          return {
            status: 429,
            body: {
              status: 'rate_limited',
              message: 'Steam 接口请求频率受限，请稍后再试或使用批量 AppID 导入。',
              dlcOwnershipAvailable: false,
              games: [],
            },
          };
        }
        if (!res.ok) {
          return {
            status: 502,
            body: {
              status: 'upstream_error',
              message: `Steam 库存接口返回 HTTP ${res.status}，请稍后重试。`,
              dlcOwnershipAvailable: false,
              games: [],
            },
          };
        }
        const json = (await res.json()) as {
          response?: {
            game_count?: number;
            games?: Array<{ appid?: number; name?: string; playtime_forever?: number }>;
          };
        };
        const rawGames = json.response?.games;
        if (!Array.isArray(rawGames)) {
          return {
            status: 200,
            body: {
              status: 'private_profile',
              steamId64,
              dlcOwnershipAvailable: false,
              message:
                '未获取到游戏列表。请确认该 Steam 资料的「游戏详情」已设为公开；或改用零密钥的批量 AppID / JSON 导入。',
              games: [],
            },
          };
        }
        const games = rawGames
          .filter((g) => typeof g.appid === 'number' && Number.isInteger(g.appid) && g.appid > 0 && g.appid <= 4294967295)
          .slice(0, 5000)
          .map((g) => ({
            appId: g.appid!,
            name: typeof g.name === 'string' && g.name.trim() ? g.name.trim().slice(0, 180) : undefined,
            playtimeMinutes:
              typeof g.playtime_forever === 'number' && Number.isSafeInteger(g.playtime_forever) && g.playtime_forever >= 0
                ? g.playtime_forever
                : undefined,
          }));
        return {
          status: 200,
          body: {
            status: 'ok',
            steamId64,
            ...(parsed.kind === 'vanity' ? { vanity: parsed.vanity } : {}),
            gameCount: games.length,
            games,
            importedAt: new Date().toISOString(),
            dlcOwnershipAvailable: false,
            dlcLimitationNote:
              'Steam 公开 Web API 不返回 DLC 所有权。以下已购游戏的 DLC 将标记为「未知」，不会假设为未购买，请进入对应游戏页手动确认。',
          },
        };
      } catch {
        return {
          status: 503,
          body: {
            status: 'upstream_error',
            message: '连接 Steam 库存接口失败，请稍后重试或使用批量 AppID 导入。',
            dlcOwnershipAvailable: false,
            games: [],
          },
        };
      }
    })().finally(() => {
      INVENTORY_PENDING.delete(invCacheKey);
    });
    INVENTORY_PENDING.set(invCacheKey, pendingReq);
  }

  const outcome = await pendingReq;
  if (outcome.status === 200 || outcome.status === 404) {
    if (INVENTORY_CACHE.size >= 128) {
      const oldest = INVENTORY_CACHE.keys().next().value;
      if (oldest !== undefined) INVENTORY_CACHE.delete(oldest);
    }
    INVENTORY_CACHE.set(invCacheKey, {
      status: outcome.status,
      body: outcome.body,
      expiresAt: Date.now() + (outcome.status === 200 ? 120 * 1000 : 60 * 1000),
    });
  }
  return jsonResponse(
    outcome.body,
    outcome.status,
    previewMode,
    outcome.status === 200 ? 'private, max-age=120' : 'no-store',
  );
}

async function handleApiGameDlcsBatch(
  appId: number,
  request: Request,
  env: Env,
  previewMode: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  const region = parseRegion(url.searchParams.get('region'));
  const rawIds = (url.searchParams.get('ids') ?? '').trim();
  if (!rawIds) {
    return jsonResponse({ appId, region, dlcs: [] }, 200, previewMode, 'no-store');
  }
  const ids = [
    ...new Set(
      rawIds
        .split(',')
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isInteger(n) && n > 0 && n <= 4294967295),
    ),
  ].slice(0, 8);

  if (ids.length === 0) {
    return jsonResponse({ error: 'invalid_ids', appId, region, dlcs: [] }, 400, previewMode, 'no-store');
  }
  if (env.LIVE_STORE_ENABLED !== 'true') {
    return jsonResponse({ error: 'disabled', appId, region, dlcs: [] }, 503, previewMode, 'no-store');
  }

  const apiBase = getStoreApiBase(env, previewMode);
  const nowMs = Date.now();

  // BUG-14 fix: Validate requested `ids` against the parent game's known DLC list so callers
  // cannot abuse `/api/games/:appid/dlcs?ids=...` to scrape arbitrary unrelated AppIDs into D1!
  let allowedDlcSet: Set<number> | null = null;
  const curatedParent = CATALOG.find((g) => g.appId === appId);
  if (curatedParent) {
    allowedDlcSet = new Set(
      curatedParent.entitlements
        .map((e) => e.appId)
        .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n !== appId),
    );
  } else if (env.DB) {
    try {
      const parentKey = `${region}:schinese:${appId}:${DATA_VERSION}`;
      const pRow = await env.DB
        .prepare('SELECT payload_json, expires_at FROM game_cache WHERE cache_key = ?')
        .bind(parentKey)
        .first<{ payload_json: string; expires_at: number }>();
      if (pRow && Number.isFinite(pRow.expires_at) && pRow.expires_at > nowMs) {
        const rawParsed = JSON.parse(pRow.payload_json) as OnDemandGamePayload | CachedDynamicEntry;
        const entry: CachedDynamicEntry = 'payload' in rawParsed ? rawParsed : { payload: rawParsed };
        const set = new Set<number>();
        for (const d of entry.payload?.dlcItems ?? []) set.add(d.appid);
        for (const id of entry.game?.deferredDlcIds ?? []) set.add(id);
        for (const id of entry.game?.unresolvedDlcIds ?? []) set.add(id);
        for (const e of entry.game?.entitlements ?? []) {
          if (typeof e.appId === 'number' && e.appId > 0 && e.appId !== appId) set.add(e.appId);
        }
        if (set.size > 0) allowedDlcSet = set;
      }
    } catch {
      // Fall through to live parent check
    }
  }
  if (!allowedDlcSet) {
    const parentLookup = getSteamLookup(true, apiBase);
    const parentPayload = await parentLookup.lookup(String(appId), region, 'schinese');
    if (parentPayload.status === 'ok') {
      allowedDlcSet = new Set((parentPayload.dlcItems ?? []).map((d) => d.appid));
    } else {
      return jsonResponse({ error: 'unknown_parent_game', appId, region, dlcs: [] }, 404, previewMode, 'no-store');
    }
  }
  const verifiedIds = ids.filter((id) => allowedDlcSet!.has(id));
  if (verifiedIds.length === 0) {
    return jsonResponse({ error: 'ids_not_in_parent_dlc_list', appId, region, dlcs: [] }, 400, previewMode, 'no-store');
  }

  const dlcs: ExtractedDlcInfo[] = [];
  const toFetch: number[] = [];

  const sanitizeDlcForParent = (info: ExtractedDlcInfo): ExtractedDlcInfo => {
    const normType = (info.type ?? info.appType ?? '').trim().toLowerCase();
    const typeOk = normType === 'dlc';
    const parentOk = info.parentAppId === appId;
    const isStandaloneExp = normType === 'game' && (info.parentAppId === null || info.parentAppId === undefined);
    if ((typeOk && parentOk) || isStandaloneExp) return info;
    return {
      ...info,
      type: info.type ?? '',
      parentAppId: info.parentAppId ?? null,
      isFree: false,
      currency: null,
      priceMinor: null,
      initialPriceMinor: null,
      discountPercent: 0,
      packages: [],
    };
  };

  if (env.DB) {
    for (const dlcId of verifiedIds) {
      const ck = `${region}:dlc:${dlcId}:${DATA_VERSION}`;
      try {
        const row = await env.DB
          .prepare('SELECT payload_json, fetched_at, expires_at FROM game_cache WHERE cache_key = ?')
          .bind(ck)
          .first<{ payload_json: string; fetched_at: number; expires_at: number }>();
        if (row && Number.isFinite(row.expires_at) && row.expires_at > nowMs) {
          const parsedInfo = JSON.parse(row.payload_json) as ExtractedDlcInfo;
          if (!parsedInfo.capturedAt && Number.isFinite(row.fetched_at) && row.fetched_at > 0) {
            parsedInfo.capturedAt = new Date(row.fetched_at).toISOString();
          }
          dlcs.push(sanitizeDlcForParent(parsedInfo));
          continue;
        }
      } catch {
        // fallback to live fetch
      }
      toFetch.push(dlcId);
    }
  } else {
    toFetch.push(...verifiedIds);
  }

  if (toFetch.length > 0) {
    const fetched = await Promise.all(
      toFetch.map(async (dlcId) => {
        const raw = await fetchSingleDlcInfo(dlcId, region, apiBase);
        return raw ? enrichGameTypedDlcWithHtml(raw, appId, region, apiBase) : null;
      }),
    );
    for (const info of fetched) {
      if (!info) continue;
      dlcs.push(sanitizeDlcForParent(info));
      if (env.DB) {
        const ck = `${region}:dlc:${info.appid}:${DATA_VERSION}`;
        const fetchedMs = info.capturedAt ? Date.parse(info.capturedAt) : nowMs;
        try {
          await env.DB
            .prepare('INSERT OR REPLACE INTO game_cache (cache_key, appid, region, lang, data_version, status, payload_json, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(ck, info.appid, region, 'schinese', DATA_VERSION, 'dlc_batch', JSON.stringify(info), Number.isFinite(fetchedMs) ? fetchedMs : nowMs, nowMs + 30 * 60 * 1000)
            .run();
        } catch {
          // ignore cache write failure
        }
      }
    }
  }

  return jsonResponse({ appId, region, dlcs }, 200, previewMode, 'public, max-age=120');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const previewMode = env.PREVIEW_MODE !== 'false';
    const method = request.method.toUpperCase();

    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, previewMode, 'no-store');
    }

    if (url.pathname === '/robots.txt') {
      const origin = env.SITE_ORIGIN || 'https://steam.thewyj.uk';
      const body = previewMode
        ? 'User-agent: *\nDisallow: /\n'
        : `User-agent: *\nAllow: /\nDisallow: /saved/\nSitemap: ${origin}/sitemap.xml\n`;
      return applyHeaders(
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
        }),
        previewMode,
      );
    }

    if (url.pathname === '/api/health') {
      const meta = await getMetaMap(env.DB);
      return jsonResponse(
        {
          ok: true,
          service: 'steam-thewyj-uk',
          preview: previewMode,
          gameCount: CATALOG.length,
          searchableCount: Number(meta.searchable_count || CATALOG.length),
          liveStoreEnabled: env.LIVE_STORE_ENABLED === 'true',
          hasWebApiKey: Boolean(env.STEAM_WEB_API_KEY?.trim()),
          activeIndexVersion: meta.active_version || 'static-5',
          activePriceVersion: meta.active_price_version || 'curated-2026-12-27',
        },
        200,
        previewMode,
        'no-store',
      );
    }

    if (url.pathname === '/api/coverage') {
      const meta = await getMetaMap(env.DB);
      let fetchedDetails = 0;
      let candidatePending = 0;
      if (env.DB) {
        try {
          const r1 = await env.DB.prepare("SELECT COUNT(DISTINCT appid) AS c FROM game_cache WHERE status IN ('ok','dlc')").first<{ c: number }>();
          const r2 = await env.DB.prepare("SELECT COUNT(*) AS c FROM candidate_queue WHERE status = 'pending'").first<{ c: number }>();
          fetchedDetails = r1?.c ?? 0;
          candidatePending = r2?.c ?? 0;
        } catch {
          // ignore
        }
      }
      const validPricedCN = CATALOG.filter((g) => g.offers.some((o) => o.prices.CN?.priceMinor !== null && o.prices.CN?.priceMinor !== undefined)).length;
      const validPricedUS = CATALOG.filter((g) => g.offers.some((o) => o.prices.US?.priceMinor !== null && o.prices.US?.priceMinor !== undefined)).length;
      return jsonResponse(
        {
          searchableGames: Number(meta.searchable_count || CATALOG.length),
          fetchedDetails,
          curatedGames: CATALOG.length,
          validPricedCN,
          validPricedUS,
          candidatePending,
          activeIndexVersion: meta.active_version || 'static-5',
          activePriceVersion: meta.active_price_version || 'curated-2026-12-27',
        },
        200,
        previewMode,
        'no-store',
      );
    }

    if (url.pathname === '/api/catalog') {
      const summary = CATALOG.map((g) => ({
        appId: g.appId,
        slug: g.slug,
        nameZh: g.nameZh,
        nameEn: g.nameEn,
        aliases: g.aliases,
        shortSummary: g.shortSummary,
        headerImage: g.headerImage,
        supportedRegions: g.supportedRegions,
        catalogVerifiedAt: g.catalogVerifiedAt,
        offerCount: g.offers.length,
        entitlementCount: g.entitlements.filter((e) => !e.isCrossGame).length,
      }));
      return jsonResponse({ games: summary, generatedAt: '2026-12-26T16:20:00Z' }, 200, previewMode, 'public, max-age=300');
    }

    if (url.pathname === '/api/search') {
      return handleApiSearch(request, env, previewMode);
    }

    if (url.pathname === '/api/inventory') {
      return handleApiInventory(request, env, previewMode);
    }

    const gameDlcsMatch = url.pathname.match(/^\/api\/games\/(\d{1,10})\/dlcs$/);
    if (gameDlcsMatch) {
      const appId = Number.parseInt(gameDlcsMatch[1], 10);
      return handleApiGameDlcsBatch(appId, request, env, previewMode);
    }

    const historyApiMatch = url.pathname.match(/^\/api\/history\/(\d{1,10})$/);
    if (historyApiMatch) {
      const appId = Number.parseInt(historyApiMatch[1], 10);
      const region = parseRegion(url.searchParams.get('region'));
      return handleApiHistory(appId, region, env, previewMode);
    }

    const gameApiMatch = url.pathname.match(/^\/api\/games\/(\d{1,10})$/);
    if (gameApiMatch) {
      const appId = Number.parseInt(gameApiMatch[1], 10);
      const region = parseRegion(url.searchParams.get('region'));
      return handleApiGameDetail(appId, region, env, previewMode);
    }

    const subApiMatch = url.pathname.match(/^\/api\/sub\/(\d{1,10})$/);
    if (subApiMatch) {
      const subId = Number.parseInt(subApiMatch[1], 10);
      const region = parseRegion(url.searchParams.get('region'));
      const lookup = getSteamLookup(env.LIVE_STORE_ENABLED === 'true', getStoreApiBase(env, previewMode));
      const pkg = await lookup.lookupPackage(subId, region);
      return jsonResponse(pkg, pkg.status === 'not_found' ? 404 : pkg.status === 'ok' ? 200 : 503, previewMode, 'public, max-age=120');
    }

    const bundleApiMatch = url.pathname.match(/^\/api\/bundle\/(\d{1,10})$/);
    if (bundleApiMatch) {
      const bundleId = Number.parseInt(bundleApiMatch[1], 10);
      const region = parseRegion(url.searchParams.get('region'));
      return jsonResponse(
        {
          kind: 'bundle',
          id: bundleId,
          region,
          status: 'redirect_only',
          storeUrl: `https://store.steampowered.com/bundle/${bundleId}/?l=schinese`,
          message: 'Steam 捆绑包定价取决于账户库存（集齐一套 / 必须一并购买），请前往 Steam 页面查看个人实时结算价。',
        },
        200,
        previewMode,
        'public, max-age=300',
      );
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ error: 'not_found' }, 404, previewMode, 'no-store');
    }

    // Try static asset (prerendered curated pages, JS, CSS, SVG, sitemap)
    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status !== 404) {
      const isHashedAsset = url.pathname.startsWith('/assets/');
      const cacheControl = isHashedAsset
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=120, must-revalidate';
      return applyHeaders(assetRes, previewMode, { 'Cache-Control': cacheControl });
    }

    // Dynamic SPA shell for ANY /game/:appId/, /sub/:id/, /bundle/:id/ route!
    const dynGameMatch = url.pathname.match(/^\/game\/(\d{1,10})\/?$/);
    const dynSubMatch = url.pathname.match(/^\/(sub|bundle)\/(\d{1,10})\/?$/);
    if (dynGameMatch || dynSubMatch) {
      if (dynGameMatch && env.DB) {
        const appId = Number.parseInt(dynGameMatch[1], 10);
        try {
          const cached = await env.DB
            .prepare("SELECT status FROM game_cache WHERE appid = ? AND status = 'not_found' AND expires_at > ? LIMIT 1")
            .bind(appId, Date.now())
            .first<{ status: string }>();
          if (cached) {
            const nfRes = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url).toString(), { method: 'GET' }));
            return applyHeaders(
              new Response(nfRes.body, {
                status: 404,
                headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
              }),
              previewMode,
              { 'X-Robots-Tag': 'noindex, nofollow' },
            );
          }
        } catch {
          // Serve SPA shell gracefully
        }
      }
      const shellRes = await env.ASSETS.fetch(new Request(new URL('/index.html', request.url).toString(), { method: 'GET' }));
      if (shellRes.status === 200) {
        const html = (await shellRes.text()).replace(
          '<div id="root">',
          '<div id="root" data-no-hydrate="true">',
        );
        return applyHeaders(
          new Response(html, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          }),
          previewMode,
          { 'X-Robots-Tag': 'noindex, nofollow' },
        );
      }
    }

    // Genuine 404 for unknown non-game routes
    const notFoundUrl = new URL('/404.html', request.url);
    const nfRes = await env.ASSETS.fetch(new Request(notFoundUrl.toString(), { method: 'GET' }));
    if (nfRes.status === 200) {
      return applyHeaders(
        new Response(nfRes.body, {
          status: 404,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        }),
        previewMode,
      );
    }
    return applyHeaders(new Response('Not Found', { status: 404 }), previewMode);
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    if (!env.DB) return;
    const startedAt = Date.now();
    const version = `p-cron-${startedAt}`;
    let refreshedCount = 0;
    let changedCount = 0;

    try {
      // BUG-14 fix: Always prune expired cache rows on scheduled runs to stay well within D1 free storage
      try {
        await env.DB.prepare('DELETE FROM game_cache WHERE expires_at < ?').bind(startedAt).run();
        await env.DB.prepare('DELETE FROM search_cache WHERE expires_at < ?').bind(startedAt).run();
      } catch {
        // Ignore if cache tables are not yet created
      }

      if (env.LIVE_STORE_ENABLED !== 'true') {
        await env.DB
          .prepare('INSERT INTO price_refresh_log (version, started_at, finished_at, refreshed_count, changed_count, status, summary) VALUES (?, ?, ?, 0, 0, ?, ?)')
          .bind(version, startedAt, Date.now(), 'skipped', 'LIVE_STORE_ENABLED is false')
          .run();
        return;
      }

      const targets = CATALOG.slice(0, 3);
      for (const game of targets) {
        const subOffers = game.offers.filter((o) => o.entityKind === 'sub').slice(0, 2);
        for (const offer of subOffers) {
          const apiBase = getStoreApiBase(env, env.PREVIEW_MODE !== 'false');
          const url = `${apiBase}/api/packagedetails?packageids=${offer.steamId}&cc=cn&l=schinese`;
          const canonicalSourceUrl = `https://store.steampowered.com/api/packagedetails?packageids=${offer.steamId}&cc=cn&l=schinese`;
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 6000);
            let res: Response;
            try {
              res = await fetch(url, { redirect: 'manual', signal: ctrl.signal });
            } finally {
              clearTimeout(timer);
            }
            if (!res.ok) continue;
            const json = (await res.json()) as Record<string, { data?: { price?: { currency?: string; final?: number; initial?: number; discount_percent?: number } } }>;
            const p = json?.[String(offer.steamId)]?.data?.price;
            if (!p || p.currency !== 'CNY' || !Number.isSafeInteger(p.final) || p.final! < 0) continue;
            const prev = offer.prices.CN?.priceMinor ?? null;
            if (prev !== p.final) changedCount++;
            refreshedCount++;
            const nowIso = new Date().toISOString();
            const validUntil = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
            await env.DB
              .prepare(
                'INSERT OR REPLACE INTO price_overrides (version, appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, fetched_at, valid_until, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              )
              .bind(version, game.appId, offer.id, 'CN', 'CNY', p.final!, p.initial ?? null, p.discount_percent ?? 0, nowIso, validUntil, canonicalSourceUrl)
              .run();

            // Record immutable history snapshot via shared helper (deduplicated within 6h if unchanged)
            await recordPriceSnapshotToD1(env.DB, {
              appid: game.appId,
              offerId: offer.id,
              region: 'CN',
              currency: 'CNY',
              priceMinor: p.final!,
              initialMinor: p.initial ?? null,
              discountPercent: p.discount_percent ?? 0,
              sourceUrl: canonicalSourceUrl,
              sourceKind: 'cron',
              isEstimated: false,
              capturedAt: nowIso,
            });
          } catch {
            // Skip transient failure; never clobber previous active version
          }
        }
      }

      if (refreshedCount > 0) {
        await env.DB
          .prepare("INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_price_version', COALESCE((SELECT value FROM catalog_meta WHERE key = 'active_price_version'), ''))")
          .run();
        await env.DB
          .prepare("INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_price_version', ?)")
          .bind(version)
          .run();
      }
      await env.DB
        .prepare('INSERT INTO price_refresh_log (version, started_at, finished_at, refreshed_count, changed_count, status, summary) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(version, startedAt, Date.now(), refreshedCount, changedCount, refreshedCount > 0 ? 'ok' : 'no_updates', `checked ${targets.length} games`)
        .run();
    } catch (err) {
      await env.DB
        .prepare('INSERT INTO price_refresh_log (version, started_at, finished_at, refreshed_count, changed_count, status, summary) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(version, startedAt, Date.now(), refreshedCount, changedCount, 'error', String(err))
        .run()
        .catch(() => {});
    }
  },
} satisfies ExportedHandler<Env>;
