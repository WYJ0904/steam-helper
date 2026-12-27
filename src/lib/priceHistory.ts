// Pure price history snapshot analysis module.
// CRITICAL HONESTY RULE: NEVER claims "Steam all-time historical low".
// Always exposes `lowScope: 'since_tracking_started'` with exact `trackingStartedAt`.
import type { CurrencyCode, StoreRegion } from '../types/catalog.js';

export type PromoChangeKind =
  | 'promo_started'
  | 'promo_ended'
  | 'price_drop'
  | 'price_rise'
  | 'discount_changed';

export interface PriceSnapshotPoint {
  appid: number;
  offerId: string;
  region: StoreRegion;
  currency: CurrencyCode;
  priceMinor: number;
  initialMinor?: number | null;
  discountPercent: number;
  promoEndsAt?: string | null;
  sourceUrl: string;
  sourceKind: 'steam_live' | 'curated' | 'cron';
  isEstimated?: boolean;
  capturedAt: string; // ISO timestamp
}

export interface PromoChangeEvent {
  kind: PromoChangeKind;
  at: string;
  fromPriceMinor: number;
  toPriceMinor: number;
  fromDiscountPercent: number;
  toDiscountPercent: number;
}

export interface OfferHistorySummary {
  appid: number;
  offerId: string;
  region: StoreRegion;
  currency: CurrencyCode;
  /** ALWAYS 'since_tracking_started' — never claims Steam all-time low */
  lowScope: 'since_tracking_started';
  trackingStartedAt: string;
  lowPriceMinor: number;
  lowRecordedAt: string;
  highPriceMinor: number;
  latestPriceMinor: number;
  latestRecordedAt: string;
  latestDiscountPercent: number;
  isAtTrackedLow: boolean;
  sampleCount: number;
  promoChanges: PromoChangeEvent[];
  recentPoints: PriceSnapshotPoint[];
}

export function isValidSnapshotPoint(
  snap: PriceSnapshotPoint,
  expectedRegion: StoreRegion,
  expectedCurrency: CurrencyCode,
): boolean {
  if (!snap || snap.isEstimated) return false;
  if (snap.region !== expectedRegion || snap.currency !== expectedCurrency) return false;
  if (!Number.isInteger(snap.appid) || snap.appid <= 0) return false;
  if (typeof snap.offerId !== 'string' || !snap.offerId.trim()) return false;
  if (!Number.isSafeInteger(snap.priceMinor) || snap.priceMinor < 0) return false;
  if (!Number.isFinite(Date.parse(snap.capturedAt))) return false;
  return true;
}

/**
 * Checks whether a new snapshot should be appended to avoid bloating D1 with identical
 * observations inside the deduplication window (default 6 hours).
 */
export function shouldRecordSnapshot(
  last: PriceSnapshotPoint | null | undefined,
  next: PriceSnapshotPoint,
  minIntervalMs = 6 * 3600 * 1000,
): boolean {
  if (!last) return true;
  // BUG-17 fix: Never deduplicate across different offers, regions, or currencies!
  if (
    last.offerId !== next.offerId ||
    last.region !== next.region ||
    last.currency !== next.currency
  ) {
    return true;
  }
  const lastMs = Date.parse(last.capturedAt);
  const nextMs = Date.parse(next.capturedAt);
  if (!Number.isFinite(lastMs) || !Number.isFinite(nextMs)) return true;
  // Reject out-of-order older timestamps for the same offer/region
  if (nextMs < lastMs) return false;
  if (
    last.priceMinor !== next.priceMinor ||
    last.discountPercent !== next.discountPercent
  ) {
    return true;
  }
  return nextMs - lastMs >= minIntervalMs;
}

/**
 * Computes per-offer, per-region price history stats and promo transitions strictly
 * from verified, non-estimated snapshots matching `region` & `currency`.
 */
export function computeOfferHistorySummary(
  snapshots: PriceSnapshotPoint[],
  region: StoreRegion,
  currency: CurrencyCode,
  maxRecentPoints = 30,
): OfferHistorySummary | null {
  const valid = snapshots
    .filter((s) => isValidSnapshotPoint(s, region, currency))
    .slice()
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));

  if (valid.length === 0) return null;

  // Deduplicate identical (offerId, region, capturedAt)
  const deduped: PriceSnapshotPoint[] = [];
  const seenKey = new Set<string>();
  for (const s of valid) {
    const key = `${s.offerId}|${s.region}|${s.capturedAt}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    deduped.push(s);
  }

  let low = deduped[0];
  let highMinor = deduped[0].priceMinor;
  const promoChanges: PromoChangeEvent[] = [];

  for (let i = 1; i < deduped.length; i++) {
    const prev = deduped[i - 1];
    const cur = deduped[i];
    if (cur.priceMinor < low.priceMinor) low = cur;
    if (cur.priceMinor > highMinor) highMinor = cur.priceMinor;

    const prevOnSale = prev.discountPercent > 0;
    const curOnSale = cur.discountPercent > 0;
    if (!prevOnSale && curOnSale) {
      promoChanges.push({
        kind: 'promo_started',
        at: cur.capturedAt,
        fromPriceMinor: prev.priceMinor,
        toPriceMinor: cur.priceMinor,
        fromDiscountPercent: prev.discountPercent,
        toDiscountPercent: cur.discountPercent,
      });
    } else if (prevOnSale && !curOnSale) {
      promoChanges.push({
        kind: 'promo_ended',
        at: cur.capturedAt,
        fromPriceMinor: prev.priceMinor,
        toPriceMinor: cur.priceMinor,
        fromDiscountPercent: prev.discountPercent,
        toDiscountPercent: cur.discountPercent,
      });
    } else if (cur.priceMinor < prev.priceMinor) {
      promoChanges.push({
        kind: 'price_drop',
        at: cur.capturedAt,
        fromPriceMinor: prev.priceMinor,
        toPriceMinor: cur.priceMinor,
        fromDiscountPercent: prev.discountPercent,
        toDiscountPercent: cur.discountPercent,
      });
    } else if (cur.priceMinor > prev.priceMinor) {
      promoChanges.push({
        kind: 'price_rise',
        at: cur.capturedAt,
        fromPriceMinor: prev.priceMinor,
        toPriceMinor: cur.priceMinor,
        fromDiscountPercent: prev.discountPercent,
        toDiscountPercent: cur.discountPercent,
      });
    } else if (cur.discountPercent !== prev.discountPercent) {
      promoChanges.push({
        kind: 'discount_changed',
        at: cur.capturedAt,
        fromPriceMinor: prev.priceMinor,
        toPriceMinor: cur.priceMinor,
        fromDiscountPercent: prev.discountPercent,
        toDiscountPercent: cur.discountPercent,
      });
    }
  }

  const first = deduped[0];
  const latest = deduped[deduped.length - 1];

  return {
    appid: latest.appid,
    offerId: latest.offerId,
    region,
    currency,
    lowScope: 'since_tracking_started',
    trackingStartedAt: first.capturedAt,
    lowPriceMinor: low.priceMinor,
    lowRecordedAt: low.capturedAt,
    highPriceMinor: highMinor,
    latestPriceMinor: latest.priceMinor,
    latestRecordedAt: latest.capturedAt,
    latestDiscountPercent: latest.discountPercent,
    isAtTrackedLow: latest.priceMinor === low.priceMinor,
    sampleCount: deduped.length,
    promoChanges: promoChanges.slice(-10).reverse(),
    recentPoints: deduped.slice(-maxRecentPoints),
  };
}

export function formatTrackedLowLabel(trackingStartedAt: string): string {
  const datePart = trackingStartedAt.slice(0, 10);
  return `本站记录以来最低（自 ${datePart} 起 · 非 Steam 全历史最低）`;
}
