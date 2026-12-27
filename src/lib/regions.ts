// Task 5: Verified multi-region metadata, Steam minor-unit display rules,
// ECB/Frankfurter reference FX snapshot (explicitly labeled as reference only),
// and compliant Steam regional restriction notices.
import type { CurrencyCode, StoreRegion } from '../types/catalog.js';

export interface RegionMeta {
  code: StoreRegion;
  cc: string;
  label: string;
  shortLabel: string;
  currency: CurrencyCode;
  symbol: string;
  /** Number of decimal digits displayed after dividing Steam's ×100 integer minor unit by 100 */
  displayDecimals: 0 | 2;
  /** Note about regional restrictions — NEVER advises bypassing Steam region rules */
  restrictionNote: string;
}

export const MULTI_REGION_LIST: RegionMeta[] = [
  {
    code: 'CN',
    cc: 'cn',
    label: '中国区 (CNY)',
    shortLabel: 'CNY',
    currency: 'CNY',
    symbol: '¥',
    displayDecimals: 2,
    restrictionNote: '仅适用于中国大陆商店地区账号；部分海外发行商可能存在锁区或发行差异。',
  },
  {
    code: 'US',
    cc: 'us',
    label: '美国区 (USD)',
    shortLabel: 'USD',
    currency: 'USD',
    symbol: '$',
    displayDecimals: 2,
    restrictionNote: '适用于美国商店地区账号，报价不含州消费税（结算页另计）。',
  },
  {
    code: 'JP',
    cc: 'jp',
    label: '日本区 (JPY)',
    shortLabel: 'JPY',
    currency: 'JPY',
    symbol: '¥',
    displayDecimals: 0,
    restrictionNote: '适用于日本商店地区账号；部分作品在日本区存在独立发行版或内容分级差异。',
  },
  {
    code: 'HK',
    cc: 'hk',
    label: '香港区 (HKD)',
    shortLabel: 'HKD',
    currency: 'HKD',
    symbol: 'HK$',
    displayDecimals: 2,
    restrictionNote: '适用于香港商店地区账号；跨区礼物与激活受 Steam 地区政策限制。',
  },
  {
    code: 'TW',
    cc: 'tw',
    label: '台湾区 (TWD)',
    shortLabel: 'TWD',
    currency: 'TWD',
    symbol: 'NT$',
    displayDecimals: 0,
    restrictionNote: '适用于台湾商店地区账号；结算币种为新台币（Steam API 仍按 ×100 整数存储）。',
  },
  {
    code: 'GB',
    cc: 'gb',
    label: '英国区 (GBP)',
    shortLabel: 'GBP',
    currency: 'GBP',
    symbol: '£',
    displayDecimals: 2,
    restrictionNote: '适用于英国商店地区账号，通常已含适用税费。',
  },
  {
    code: 'EU',
    cc: 'de',
    label: '欧元区 (EUR · 德国区参考)',
    shortLabel: 'EUR (de)',
    currency: 'EUR',
    symbol: '€',
    displayDecimals: 2,
    restrictionNote: '当前数据口径为 Steam 德国区（cc=de）公开报价；其他欧元区国家可能因增值税率或内容分级存在差异。',
  },
];

export const MULTI_REGION_META: Record<StoreRegion, RegionMeta> = Object.fromEntries(
  MULTI_REGION_LIST.map((r) => [r.code, r]),
) as Record<StoreRegion, RegionMeta>;

export interface FxRateSnapshot {
  base: 'CNY';
  date: string; // ECB reference date
  source: string;
  /** Units of target currency per 1 CNY. Null when official feed omits the currency (e.g. TWD). */
  ratesFromCny: Record<CurrencyCode, number | null>;
}

/**
 * Real verified snapshot fetched from https://api.frankfurter.dev/v1/latest?base=CNY&symbols=USD,JPY,HKD,GBP,EUR
 * on 2026-12-27 (ECB date: 2026-12-24). TWD is honestly null because ECB does not publish TWD.
 */
export const DEFAULT_FX_SNAPSHOT: FxRateSnapshot = {
  base: 'CNY',
  date: '2026-12-24',
  source: 'ECB / Frankfurter 参考汇率',
  ratesFromCny: {
    CNY: 1,
    USD: 0.14972,
    JPY: 24.248,
    HKD: 1.1735,
    TWD: null,
    GBP: 0.1172,
    EUR: 0.13999,
  },
};

export const REGION_COMPLIANCE_NOTICE =
  '多区服价格仅用于查看各区原始定价与版本差异，不引导变更商店地区或绕过 Steam 区域购买规则；请以本人账号所属区服的 Steam 结算页为准。';

export function isSupportedRegion(raw: unknown): raw is StoreRegion {
  return (
    raw === 'CN' ||
    raw === 'US' ||
    raw === 'JP' ||
    raw === 'HK' ||
    raw === 'TW' ||
    raw === 'GB' ||
    raw === 'EU'
  );
}

/**
 * Formats a Steam ×100 integer minor unit amount in its original currency.
 * Verified live against Steam appdetails API on 2026-12-27:
 * JPY (99700 -> ¥ 997) and TWD (29700 -> NT$ 297) use 0 decimals after dividing by 100.
 */
export function formatOriginalCurrency(
  minor: number | null | undefined,
  currency: CurrencyCode,
): string {
  if (minor === null || minor === undefined || !Number.isSafeInteger(minor)) {
    return '价格未知';
  }
  const meta = MULTI_REGION_LIST.find((r) => r.currency === currency) ?? MULTI_REGION_LIST[0];
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  if (meta.displayDecimals === 0) {
    const whole = Math.round(abs / 100);
    return `${sign}${meta.symbol} ${whole}`;
  }
  const major = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${meta.symbol} ${major}.${cents}`;
}

/**
 * Converts an original-currency Steam minor amount into a REFERENCE CNY minor amount
 * strictly for side-by-side reading — NEVER stored or treated as a real CN Steam price!
 */
export function toReferenceCnyMinor(
  minor: number | null | undefined,
  currency: CurrencyCode,
  fx: FxRateSnapshot = DEFAULT_FX_SNAPSHOT,
): { cnyMinor: number; date: string; source: string } | null {
  if (minor === null || minor === undefined || !Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  if (currency === 'CNY') return null;
  const rate = fx.ratesFromCny[currency];
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  const cnyMinor = Math.round(minor / rate);
  return { cnyMinor, date: fx.date, source: fx.source };
}
