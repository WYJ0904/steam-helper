// Server-only Steam Store on-demand lookup with:
// - Single-flight request coalescing
// - Strict region/currency validation (never mixes currencies, 0 !== free)
// - Bounded DLC fan-out (max 6 per single game request)
// - Negative short-TTL caching & circuit breaker
// - Honest classification (game | dlc | not_game | age_gated | not_found | upstream_error)
import { extractExpansionEditions, extractPassEditions } from './steamParser.js';
import { resolveInput } from './steamIndex.js';
import type { CurrencyCode, StoreRegion } from '../types/catalog.js';
import { MULTI_REGION_META } from './regions.js';

export type OnDemandStatus =
  | 'ok'
  | 'dlc'
  | 'not_game'
  | 'age_gated'
  | 'not_found'
  | 'rate_limited'
  | 'upstream_error'
  | 'disabled';

export interface OnDemandDlcSummary {
  appid: number;
  name: string;
  shortDescription?: string;
  type?: string;
  parentAppId?: number | null;
  parentVerified?: boolean;
  isFree: boolean;
  priceMinor: number | null;
  initialPriceMinor: number | null;
  discountPercent: number;
  currency: CurrencyCode | null;
  packages?: number[];
  storeUrl: string;
  status: 'ok' | 'unpriced' | 'deferred';
}

export interface OnDemandGamePayload {
  status: OnDemandStatus;
  appid: number;
  region: StoreRegion;
  currency: CurrencyCode;
  lang: string;
  title?: string;
  type?: string;
  parentAppId?: number | null;
  headerImage?: string;
  shortDescription?: string;
  releaseDate?: string;
  developers?: string[];
  publishers?: string[];
  isFree?: boolean;
  samplePrice?: {
    currency: CurrencyCode;
    priceMinor: number;
    initialPriceMinor: number | null;
    discountPercent: number;
    scope: 'app_reference_only';
  } | null;
  passEditions?: string[];
  hasNamedExpansions?: boolean;
  dlcTotalCount?: number;
  dlcItems?: OnDemandDlcSummary[];
  packages?: number[];
  observedAt: number;
  expiresAt: number;
  storeUrl: string;
  message?: string;
  canClaimLowest: false;
  source: 'on_demand_store';
  cache?: 'hit' | 'miss';
  cacheLayer?: 'memory' | 'd1' | 'origin';
}

export interface OnDemandPackagePayload {
  kind: 'sub' | 'bundle';
  id: number;
  region: StoreRegion;
  currency: CurrencyCode;
  status: 'ok' | 'not_found' | 'upstream_error' | 'disabled';
  name?: string;
  priceMinor?: number | null;
  initialPriceMinor?: number | null;
  discountPercent?: number;
  apps?: Array<{ appid: number; name: string }>;
  storeUrl: string;
  observedAt: number;
  expiresAt: number;
  message?: string;
}

const REGION_CURRENCY: Record<StoreRegion, CurrencyCode> = {
  CN: 'CNY',
  US: 'USD',
  JP: 'JPY',
  HK: 'HKD',
  TW: 'TWD',
  GB: 'GBP',
  EU: 'EUR',
};

function regionToSteamCc(region: StoreRegion): string {
  return MULTI_REGION_META[region]?.cc ?? region.toLowerCase();
}

const isValidId = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;

export interface LookupOptions {
  allowStore?: boolean;
  storeOrigin?: string;
  fetcher?: typeof fetch;
  now?: () => number;
  maxEntries?: number;
  maxDlcFetch?: number;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  timeoutMs?: number;
}

export function createSteamLookup(options: LookupOptions = {}) {
  const {
    allowStore = false,
    storeOrigin = 'https://store.steampowered.com',
    fetcher = fetch,
    now = Date.now,
    maxEntries = 256,
    maxDlcFetch = 6,
    positiveTtlMs = 15 * 60 * 1000,
    negativeTtlMs = 60 * 1000,
    timeoutMs = 5000,
  } = options;
  const apiBase =
    storeOrigin === 'http://127.0.0.1:8789'
      ? storeOrigin
      : 'https://store.steampowered.com';

  const hot = new Map<string, OnDemandGamePayload>();
  const pending = new Map<string, {started: number; result: Promise<OnDemandGamePayload>}>();
  let consecutiveFailures = 0;
  let circuitOpenUntil = 0;
  let retryUntil = 0;

  function cachePut(key: string, value: OnDemandGamePayload): void {
    if (hot.size >= maxEntries) {
      const oldest = hot.keys().next().value;
      if (oldest !== undefined) hot.delete(oldest);
    }
    hot.set(key, value);
  }

  async function fetchWithTimeout(url: URL, ms: number): Promise<Response> {
    return fetcher(url, {redirect:'manual',signal:AbortSignal.timeout(ms)});
  }

  async function fetchAppDetailsRaw(appid: number, region: StoreRegion, lang: string) {
    const url = new URL(`${apiBase}/api/appdetails`);
    url.searchParams.set('appids', String(appid));
    url.searchParams.set('cc', regionToSteamCc(region));
    url.searchParams.set('l', lang);
    const res = await fetchWithTimeout(url, timeoutMs);
    if (!res.ok) {
      throw Object.assign(new Error(`Store HTTP ${res.status}`), {
        status: res.status,
        retryAfter: res.headers?.get('retry-after'),
      });
    }
    const json = (await res.json()) as Record<string, { success?: boolean; data?: Record<string, unknown> }>;
    return json?.[String(appid)];
  }

  async function loadGame(appid: number, region: StoreRegion, lang: string): Promise<OnDemandGamePayload> {
    const observedAt = now();
    const currency = REGION_CURRENCY[region];
    const storeUrl = `https://store.steampowered.com/app/${appid}/?l=${lang}`;

    if (observedAt < retryUntil) {
      return {status:'rate_limited',appid,region,currency,lang,observedAt,expiresAt:retryUntil,storeUrl,
        message:'Steam 暂时限制请求，请稍后重试。',canClaimLowest:false,source:'on_demand_store'};
    }
    if (observedAt < circuitOpenUntil) {
      return {
        status: 'upstream_error',
        appid,
        region,
        currency,
        lang,
        observedAt,
        expiresAt: Math.min(circuitOpenUntil, observedAt + 30000),
        storeUrl,
        message: '上游商店接口暂不可用，请稍后重试或前往 Steam 商店核实。',
        canClaimLowest: false,
        source: 'on_demand_store',
        cache: 'miss',
        cacheLayer: 'origin',
      };
    }

    let rec: { success?: boolean; data?: Record<string, unknown> } | undefined;
    try {
      rec = await fetchAppDetailsRaw(appid, region, lang);
      consecutiveFailures = 0;
    } catch (err) {
      const e = err as { status?: number; message?: string };
      if (e.status === 429) {
        const retry = (err as {retryAfter?:string}).retryAfter ?? '';
        const delay = /^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry)-now();
        retryUntil = now()+Math.max(1000,Number.isFinite(delay)?delay:negativeTtlMs);
        consecutiveFailures++;
        if (consecutiveFailures >= 5) circuitOpenUntil = observedAt + 30000;
        return {
          status: 'rate_limited',
          appid,
          region,
          currency,
          lang,
          observedAt,
          expiresAt: retryUntil,
          storeUrl,
          message: '请求过于频繁，已被 Steam 限流，请稍后再试。',
          canClaimLowest: false,
          source: 'on_demand_store',
          cache: 'miss',
          cacheLayer: 'origin',
        };
      }
      consecutiveFailures++;
      if (consecutiveFailures >= 5) circuitOpenUntil = observedAt + 30000;
      return {
        status: 'upstream_error',
        appid,
        region,
        currency,
        lang,
        observedAt,
        expiresAt: observedAt + negativeTtlMs,
        storeUrl,
        message: '暂无法连接 Steam 商店接口，请稍后重试或直接打开 Steam 页面。',
        canClaimLowest: false,
        source: 'on_demand_store',
        cache: 'miss',
        cacheLayer: 'origin',
      };
    }

    const d = rec?.data;
    if (!rec || rec.success !== true || !d) {
      return {
        status: 'not_found',
        appid,
        region,
        currency,
        lang,
        observedAt,
        expiresAt: observedAt + negativeTtlMs,
        storeUrl,
        message: 'Steam 商店未返回该 AppID，可能不存在、已下架或当前区服不可见。',
        canClaimLowest: false,
        source: 'on_demand_store',
        cache: 'miss',
        cacheLayer: 'origin',
      };
    }

    // Strict identity match: wrong steam_appid MUST NOT be cached as target!
    if (d.steam_appid !== appid || typeof d.name !== 'string' || !d.name.trim() || typeof d.type !== 'string') {
      throw new Error('No verified app identity');
    }

    const appType = d.type.toLowerCase();
    const isFree = d.is_free === true;
    const po = d.price_overview as
      | { currency?: string; final?: number; initial?: number; discount_percent?: number }
      | undefined;

    // Zero is NOT treated as free; mismatched currency is discarded cleanly!
    const samplePrice =
      po &&
      po.currency === currency &&
      typeof po.final === 'number' &&
      Number.isSafeInteger(po.final) &&
      po.final > 0
        ? {
            currency,
            priceMinor: po.final,
            initialPriceMinor:
              typeof po.initial === 'number' && Number.isSafeInteger(po.initial) && po.initial > 0
                ? po.initial
                : null,
            discountPercent: typeof po.discount_percent === 'number' ? po.discount_percent : 0,
            scope: 'app_reference_only' as const,
          }
        : null;

    const fullgame = d.fullgame as { appid?: number | string } | undefined;
    const parsedParent = fullgame?.appid !== undefined ? Number(fullgame.appid) : null;
    const parentAppId = isValidId(parsedParent) ? parsedParent : null;

    const dlcIds = Array.isArray(d.dlc)
      ? [...new Set(d.dlc.filter(isValidId))]
      : [];
    const packages = Array.isArray(d.packages)
      ? [...new Set(d.packages.filter(isValidId))]
      : [];

    // Fetch at most maxDlcFetch DLC summaries so a 50-DLC game never hammers upstream!
    const dlcItems: OnDemandDlcSummary[] = [];
    if (appType === 'game' && dlcIds.length > 0) {
      const toFetch = dlcIds.slice(0, maxDlcFetch);
      const fetched = await Promise.all(
        toFetch.map(async (dlcId): Promise<OnDemandDlcSummary> => {
          try {
            const subRec = await fetchAppDetailsRaw(dlcId, region, lang);
            const sd = subRec?.data;
            if (!subRec?.success || !sd || sd.steam_appid !== dlcId || typeof sd.name !== 'string') {
              return {
                appid: dlcId,
                name: `DLC ${dlcId}`,
                isFree: false,
                priceMinor: null,
                initialPriceMinor: null,
                discountPercent: 0,
                currency: null,
                storeUrl: `https://store.steampowered.com/app/${dlcId}/?l=${lang}`,
                status: 'unpriced',
              };
            }
            const dlcType = typeof sd.type === 'string' ? sd.type.trim().toLowerCase() : '';
            const sdFullgame = sd.fullgame as { appid?: number | string } | undefined;
            const rawDlcParent =
              typeof sdFullgame?.appid === 'number'
                ? sdFullgame.appid
                : typeof sdFullgame?.appid === 'string' && /^[1-9]\d{0,9}$/.test(sdFullgame.appid.trim())
                  ? Number(sdFullgame.appid.trim())
                  : NaN;
            const dlcParentAppId = isValidId(rawDlcParent) ? rawDlcParent : null;
            const isStandaloneExpansion = dlcType === 'game' && dlcParentAppId === null;
            // NEW-03 fix: Only set parentVerified=true when Steam explicitly declares type=dlc & fullgame.appid=appid.
            // Standalone-looking type=game entries with null parent remain parentVerified=false until HTML prerequisite check!
            const parentVerified = dlcType === 'dlc' && dlcParentAppId === appid;
            const allowPriceAndPackages = parentVerified || isStandaloneExpansion;
            const dlcPackages = Array.isArray(sd.packages)
              ? [...new Set((sd.packages as unknown[]).filter(isValidId))]
              : [];
            const spo = sd.price_overview as
              | { currency?: string; final?: number; initial?: number; discount_percent?: number }
              | undefined;
            const validPrice =
              allowPriceAndPackages &&
              spo &&
              spo.currency === currency &&
              typeof spo.final === 'number' &&
              Number.isSafeInteger(spo.final) &&
              spo.final > 0;
            return {
              appid: dlcId,
              name: sd.name.trim(),
              shortDescription:
                typeof sd.short_description === 'string'
                  ? sd.short_description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320)
                  : undefined,
              type: dlcType || undefined,
              parentAppId: dlcParentAppId,
              parentVerified,
              isFree: allowPriceAndPackages ? sd.is_free === true : false,
              priceMinor: validPrice ? spo.final! : null,
              initialPriceMinor:
                validPrice && typeof spo.initial === 'number' && Number.isSafeInteger(spo.initial)
                  ? spo.initial
                  : null,
              discountPercent: validPrice && typeof spo.discount_percent === 'number' ? spo.discount_percent : 0,
              currency: validPrice ? currency : null,
              packages: allowPriceAndPackages ? dlcPackages : [],
              storeUrl: `https://store.steampowered.com/app/${dlcId}/?l=${lang}`,
              status: allowPriceAndPackages && (validPrice || sd.is_free === true) ? 'ok' : 'unpriced',
            };
          } catch {
            return {
              appid: dlcId,
              name: `DLC ${dlcId}`,
              isFree: false,
              priceMinor: null,
              initialPriceMinor: null,
              discountPercent: 0,
              currency: null,
              storeUrl: `https://store.steampowered.com/app/${dlcId}/?l=${lang}`,
              status: 'unpriced',
            };
          }
        }),
      );
      dlcItems.push(...fetched);
      for (const deferredId of dlcIds.slice(maxDlcFetch)) {
        dlcItems.push({
          appid: deferredId,
          name: `DLC ${deferredId}`,
          isFree: false,
          priceMinor: null,
          initialPriceMinor: null,
          discountPercent: 0,
          currency: null,
          storeUrl: `https://store.steampowered.com/app/${deferredId}/?l=${lang}`,
          status: 'deferred',
        });
      }
    }

    const releaseObj = d.release_date as { date?: string } | undefined;
    const status: OnDemandStatus =
      appType === 'dlc' ? 'dlc' : appType === 'game' ? 'ok' : 'not_game';

    return {
      status,
      appid,
      region,
      currency,
      lang,
      title: d.name.trim().slice(0, 512),
      type: appType,
      parentAppId,
      headerImage: typeof d.header_image === 'string' ? d.header_image : undefined,
      shortDescription:
        typeof d.short_description === 'string'
          ? d.short_description.replace(/<[^>]+>/g, '').slice(0, 220)
          : undefined,
      releaseDate: typeof releaseObj?.date === 'string' ? releaseObj.date : undefined,
      developers: Array.isArray(d.developers) ? (d.developers as string[]).slice(0, 3) : undefined,
      publishers: Array.isArray(d.publishers) ? (d.publishers as string[]).slice(0, 3) : undefined,
      isFree,
      samplePrice,
      passEditions:extractPassEditions(d.detailed_description),
      hasNamedExpansions:extractExpansionEditions(d.detailed_description).length>0,
      dlcTotalCount: dlcIds.length,
      dlcItems,
      packages,
      observedAt,
      expiresAt: observedAt + positiveTtlMs,
      storeUrl,
      canClaimLowest: false,
      source: 'on_demand_store',
      cache: 'miss',
      cacheLayer: 'origin',
    };
  }

  async function lookup(input: string, region: StoreRegion, lang = 'schinese'): Promise<OnDemandGamePayload> {
    const target = resolveInput(input);
    if (!target || target.kind !== 'app' || !Object.hasOwn(REGION_CURRENCY, region)) {
      throw new Error('Use a valid app ID and CN or US');
    }
    const currency = REGION_CURRENCY[region];
    if (!allowStore) {
      return {
        status: 'disabled',
        appid: target.id,
        region,
        currency,
        lang,
        observedAt: now(),
        expiresAt: now() + negativeTtlMs,
        storeUrl: `https://store.steampowered.com/app/${target.id}/?l=${lang}`,
        message: '当前环境未启用 Steam 商店实时查询，请前往 Steam 商店核实或导入离线目录。',
        canClaimLowest: false,
        source: 'on_demand_store',
        cache: 'miss',
        cacheLayer: 'origin',
      };
    }

    const key = `${region}:${lang}:${target.id}`;
    const cached = hot.get(key);
    if (cached && cached.expiresAt > now()) {
      return { ...structuredClone(cached), cache: 'hit', cacheLayer: 'memory' };
    }

    let active = pending.get(key);
    if (!active || now() - active.started >= timeoutMs * 2 + 1000) {
      const result = loadGame(target.id, region, lang);
      active = {started:now(),result};
      pending.set(key,active);
    }
    try {
      const result=await active.result;
      if (pending.get(key) === active && ['ok','dlc','not_game','not_found'].includes(result.status)) {
        cachePut(key,result);
      }
      return structuredClone(result);
    } finally {
      if (pending.get(key) === active) pending.delete(key);
    }
  }

  async function lookupPackage(id: number, region: StoreRegion): Promise<OnDemandPackagePayload> {
    const currency = REGION_CURRENCY[region];
    const observedAt = now();
    const storeUrl = `https://store.steampowered.com/sub/${id}/?l=schinese`;
    if (!isValidId(id)) throw new Error('Invalid package ID');
    if (!allowStore) {
      return {
        kind: 'sub',
        id,
        region,
        currency,
        status: 'disabled',
        storeUrl,
        observedAt,
        expiresAt: observedAt + negativeTtlMs,
        message: '实时查询未开启，请直接前往 Steam 程序包页面查看。',
      };
    }
    try {
      const url = new URL(`${apiBase}/api/packagedetails`);
      url.searchParams.set('packageids', String(id));
      url.searchParams.set('cc', regionToSteamCc(region));
      url.searchParams.set('l', 'schinese');
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as Record<string, { success?: boolean; data?: Record<string, unknown> }>;
      const rec = json?.[String(id)];
      if (!rec?.success || !rec.data) {
        return { kind: 'sub', id, region, currency, status: 'not_found', storeUrl, observedAt, expiresAt: observedAt + negativeTtlMs, message: '未查到该程序包信息，可能已下架或区服不可见。' };
      }
      const d = rec.data;
      const p = d.price as { currency?: string; final?: number; initial?: number; discount_percent?: number } | undefined;
      const validPrice = p && p.currency === currency && typeof p.final === 'number' && Number.isSafeInteger(p.final) && p.final > 0;
      const apps = Array.isArray(d.apps)
        ? (d.apps as Array<{ id?: number | string; name?: string }>)
            .map((a) => {
              const appid =
                typeof a?.id === 'number'
                  ? a.id
                  : typeof a?.id === 'string' && /^[1-9]\d{0,9}$/.test(a.id.trim())
                    ? Number(a.id.trim())
                    : NaN;
              if (!isValidId(appid)) return null;
              const name = typeof a?.name === 'string' && a.name.trim() ? a.name.trim() : `Steam 商品 ${appid}`;
              return { appid, name };
            })
            .filter((a): a is { appid: number; name: string } => a !== null)
            .slice(0, 40)
        : [];
      return {
        kind: 'sub',
        id,
        region,
        currency,
        status: 'ok',
        name: typeof d.name === 'string' ? d.name : `程序包 ${id}`,
        priceMinor: validPrice ? p.final! : null,
        initialPriceMinor: validPrice && typeof p.initial === 'number' ? p.initial : null,
        discountPercent: validPrice && typeof p.discount_percent === 'number' ? p.discount_percent : 0,
        apps,
        storeUrl,
        observedAt,
        expiresAt: observedAt + positiveTtlMs,
      };
    } catch {
      return {
        kind: 'sub',
        id,
        region,
        currency,
        status: 'upstream_error',
        storeUrl,
        observedAt,
        expiresAt: observedAt + negativeTtlMs,
        message: '暂无法查询该程序包，请前往 Steam 页面核实。',
      };
    }
  }

  function clearMemoryCache(): void {
    hot.clear();
  }

  return { lookup, lookupPackage, clearMemoryCache };
}
