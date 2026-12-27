import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeOfferHistorySummary,
  formatTrackedLowLabel,
  shouldRecordSnapshot,
} from '../dist-qa/lib/priceHistory.js';

test('Task 2: computeOfferHistorySummary tracks per-region lows honestly and detects promo transitions', () => {
  const snaps = [
    { appid: 2050650, offerId: 'sub/994065', region: 'CN', currency: 'CNY', priceMinor: 19800, discountPercent: 0, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-01T00:00:00Z' },
    // Cross-currency USD MUST be ignored in CN summary
    { appid: 2050650, offerId: 'sub/994065', region: 'US', currency: 'USD', priceMinor: 999, discountPercent: 75, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-05T00:00:00Z' },
    // Estimated dynamic bundle snapshot MUST be excluded from confirmed low
    { appid: 2050650, offerId: 'sub/994065', region: 'CN', currency: 'CNY', priceMinor: 1000, discountPercent: 95, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'steam_live', isEstimated: true, capturedAt: '2026-12-06T00:00:00Z' },
    { appid: 2050650, offerId: 'sub/994065', region: 'CN', currency: 'CNY', priceMinor: 9900, discountPercent: 50, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-10T00:00:00Z' },
    { appid: 2050650, offerId: 'sub/994065', region: 'CN', currency: 'CNY', priceMinor: 7440, discountPercent: 62, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-15T00:00:00Z' },
    { appid: 2050650, offerId: 'sub/994065', region: 'CN', currency: 'CNY', priceMinor: 19800, discountPercent: 0, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-20T00:00:00Z' },
  ];

  const summary = computeOfferHistorySummary(snaps, 'CN', 'CNY');
  assert.ok(summary);
  assert.equal(summary.lowScope, 'since_tracking_started');
  assert.equal(summary.trackingStartedAt, '2026-12-01T00:00:00Z');
  assert.equal(summary.lowPriceMinor, 7440);
  assert.equal(summary.lowRecordedAt, '2026-12-15T00:00:00Z');
  assert.equal(summary.highPriceMinor, 19800);
  assert.equal(summary.latestPriceMinor, 19800);
  assert.equal(summary.isAtTrackedLow, false);
  assert.equal(summary.sampleCount, 4);
  assert.deepEqual(
    summary.promoChanges.map((e) => e.kind),
    ['promo_ended', 'price_drop', 'promo_started'],
  );

  const label = formatTrackedLowLabel(summary.trackingStartedAt);
  assert.ok(label.includes('本站记录以来最低'));
  assert.ok(label.includes('非 Steam 全历史最低'));
});

test('Task 2: shouldRecordSnapshot deduplicates unchanged prices within 6h window', () => {
  const base = { appid: 1, offerId: 'sub/1', region: 'CN', currency: 'CNY', priceMinor: 5000, discountPercent: 0, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-27T00:00:00Z' };
  const sameWithin = { ...base, capturedAt: '2026-12-27T02:00:00Z' };
  const sameAfter = { ...base, capturedAt: '2026-12-27T07:00:00Z' };
  const changed = { ...base, priceMinor: 4000, discountPercent: 20, capturedAt: '2026-12-27T01:00:00Z' };
  assert.equal(shouldRecordSnapshot(base, sameWithin), false);
  assert.equal(shouldRecordSnapshot(base, sameAfter), true);
  assert.equal(shouldRecordSnapshot(base, changed), true);
});
