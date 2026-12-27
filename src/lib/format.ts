import type { CurrencyCode } from '../types/catalog.js';
import { formatOriginalCurrency } from './regions.js';

export function formatMoney(minor: number | null | undefined, currency: CurrencyCode): string {
  return formatOriginalCurrency(minor, currency);
}

export function formatDelta(minor: number, currency: CurrencyCode): string {
  if (minor === 0) return '同价';
  const sign = minor > 0 ? '+' : '-';
  return `${sign}${formatMoney(Math.abs(minor), currency)}`;
}

export function formatDateShort(iso: string | undefined): string {
  if (!iso) return '未标注';
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    // Convert UTC timestamp deterministically to UTC+8 (Asia/Shanghai) without host TZ variance
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      const cst = new Date(ms + 8 * 3600 * 1000);
      const y = cst.getUTCFullYear();
      const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
      const day = String(cst.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
    return match[1];
  }
  return iso.slice(0, 10);
}

export function parseUserPriceToMinor(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/(?:HK|NT|US)\$/gi, '')
    .replace(/[¥￥$£€,\s]/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [majorStr, fracStr = ''] = cleaned.split('.');
  const major = Number.parseInt(majorStr, 10);
  const frac = Number.parseInt(fracStr.padEnd(2, '0'), 10);
  const minor = major * 100 + frac;
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  return minor;
}
