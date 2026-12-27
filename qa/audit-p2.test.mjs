// Independent regression tests for Audit P2 bugs BUG-16 through BUG-19.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { solveDetailed } from '../dist-qa/solver/solve.js';
import { shouldRecordSnapshot } from '../dist-qa/lib/priceHistory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readSrc(rel) {
  return fs.readFileSync(path.join(rootDir, rel), 'utf8');
}

test('BUG-16: solveDetailed returns lexicographically smallest valid plan order even after forced unique extraction', () => {
  // Exact witness 1 from verify-solver-edge.mjs: prerequisite chain + forced unique offer
  const lexInput = {
    owned: [],
    target: ['A', 'B'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'o_z', items: ['A'], kind: 'fixed', price: 10, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
      { id: 'o_a', items: ['X'], kind: 'fixed', price: 10, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
      { id: 'o_b', items: ['B'], kind: 'fixed', price: 10, requires: ['X'], region: 'CN', currency: 'CNY', available: true, verified: true },
    ],
  };
  const lexRes = solveDetailed(lexInput);
  assert.equal(lexRes?.cost, 30);
  assert.deepEqual(lexRes?.ids, ['o_a', 'o_b', 'o_z']);

  // Exact witness 2 from verify-solver-edge.mjs: forced unique offer z_fixed + non-unique a_fixed/b_fixed_dup
  const trickyInput = {
    owned: [],
    target: ['A', 'B'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'z_fixed', items: ['A'], kind: 'fixed', price: 50, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
      { id: 'a_fixed', items: ['B'], kind: 'fixed', price: 50, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
      { id: 'b_fixed_dup', items: ['B'], kind: 'fixed', price: 50, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
    ],
  };
  const trickyRes = solveDetailed(trickyInput);
  assert.equal(trickyRes?.cost, 100);
  assert.deepEqual(trickyRes?.ids, ['a_fixed', 'z_fixed']);

  // Must preserve together-bundle ordering constraint (must buy z_together BEFORE a_fixed!)
  const togetherOrderInput = {
    owned: [],
    target: ['A', 'B'],
    region: 'CN',
    currency: 'CNY',
    offers: [
      { id: 'z_together', items: ['A', 'X'], kind: 'together', price: 20, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
      { id: 'a_overlap', items: ['X', 'B'], kind: 'fixed', price: 20, requires: [], region: 'CN', currency: 'CNY', available: true, verified: true },
    ],
  };
  const togetherRes = solveDetailed(togetherOrderInput);
  assert.equal(togetherRes?.cost, 40);
  assert.deepEqual(togetherRes?.ids, ['z_together', 'a_overlap']);
});

test('BUG-17: shouldRecordSnapshot checks offerId/region/currency & out-of-order timestamps; PriceHistorySection renders discount_changed accurately', () => {
  const snapA = { appid: 1, offerId: 'sub/1', region: 'CN', currency: 'CNY', priceMinor: 5000, discountPercent: 0, sourceUrl: 'https://store.steampowered.com/', sourceKind: 'cron', capturedAt: '2026-12-27T02:00:00Z' };
  const snapDiffOffer = { ...snapA, offerId: 'sub/2', capturedAt: '2026-12-27T02:30:00Z' };
  const snapDiffRegion = { ...snapA, region: 'US', currency: 'USD', capturedAt: '2026-12-27T02:30:00Z' };
  const snapOlder = { ...snapA, priceMinor: 4000, capturedAt: '2026-12-27T01:00:00Z' };

  assert.equal(shouldRecordSnapshot(snapA, snapDiffOffer), true);
  assert.equal(shouldRecordSnapshot(snapA, snapDiffRegion), true);
  assert.equal(shouldRecordSnapshot(snapA, snapOlder), false);

  const sectionSrc = readSrc('src/components/PriceHistorySection.tsx');
  assert.ok(sectionSrc.includes("kind === 'discount_changed'"));
  assert.ok(sectionSrc.includes('折扣变动'));
});

test('BUG-18: migration 0003 preserved & 0004 adds version column to catalog_fts; SubOrBundlePage guards storeUrl via isSafeSteamStoreUrl', () => {
  const m3Sql = readSrc('migrations/0003_search_fts5.sql');
  const m4Sql = readSrc('migrations/0004_fts5_version.sql');
  assert.ok(!/version\s+UNINDEXED/i.test(m3Sql), '0003_search_fts5.sql must stay untouched legacy schema');
  assert.ok(/DROP TABLE IF EXISTS catalog_fts/i.test(m4Sql));
  assert.ok(/CREATE VIRTUAL TABLE catalog_fts USING fts5\([\s\S]*version\s+UNINDEXED/i.test(m4Sql));

  const subPageSrc = readSrc('src/pages/SubOrBundlePage.tsx');
  assert.ok(subPageSrc.includes('isSafeSteamStoreUrl(data.storeUrl)'));
});

test('BUG-19: GamePage formats free zero price in active currency (no hardcoded ¥ 0.00) & ManualQuoteModal respects 0-decimal currencies', () => {
  const gamePageSrc = readSrc('src/pages/GamePage.tsx');
  assert.ok(!gamePageSrc.includes("`¥ 0.00`"));
  assert.ok(!gamePageSrc.includes("'¥ 0.00'"));
  assert.ok(gamePageSrc.includes('formatMoney(0, primary.currency)'));

  const modalSrc = readSrc('src/components/ManualQuoteModal.tsx');
  assert.ok(modalSrc.includes('displayDecimals === 0'));
  assert.ok(modalSrc.includes('Math.round(existingMinor / 100)'));
});
