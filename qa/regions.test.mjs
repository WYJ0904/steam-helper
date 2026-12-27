import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_FX_SNAPSHOT,
  formatOriginalCurrency,
  isSupportedRegion,
  MULTI_REGION_LIST,
  toReferenceCnyMinor,
} from '../dist-qa/lib/regions.js';

test('Task 5: formatOriginalCurrency matches live Steam price_overview outputs across 7 regions', () => {
  // Exact values verified live against Steam /api/appdetails?appids=2050650 on 2026-12-27
  assert.equal(formatOriginalCurrency(4950, 'CNY'), '¥ 49.50');
  assert.equal(formatOriginalCurrency(999, 'USD'), '$ 9.99');
  assert.equal(formatOriginalCurrency(99700, 'JPY'), '¥ 997');
  assert.equal(formatOriginalCurrency(7450, 'HKD'), 'HK$ 74.50');
  assert.equal(formatOriginalCurrency(29700, 'TWD'), 'NT$ 297');
  assert.equal(formatOriginalCurrency(874, 'GBP'), '£ 8.74');
  assert.equal(formatOriginalCurrency(999, 'EUR'), '€ 9.99');
  assert.equal(formatOriginalCurrency(null, 'JPY'), '价格未知');
});

test('Task 5: reference FX conversion preserves date/source and never fabricates missing TWD rate', () => {
  const jpy = toReferenceCnyMinor(99700, 'JPY', DEFAULT_FX_SNAPSHOT);
  assert.ok(jpy);
  assert.equal(jpy.date, '2026-12-24');
  assert.ok(jpy.cnyMinor > 3000 && jpy.cnyMinor < 6000);

  assert.equal(toReferenceCnyMinor(4950, 'CNY', DEFAULT_FX_SNAPSHOT), null);
  assert.equal(toReferenceCnyMinor(29700, 'TWD', DEFAULT_FX_SNAPSHOT), null); // ECB omits TWD -> never fabricate!

  for (const r of MULTI_REGION_LIST) {
    assert.equal(isSupportedRegion(r.code), true);
    assert.ok(r.restrictionNote.length > 0);
  }
  assert.equal(isSupportedRegion('RU'), false);
});
