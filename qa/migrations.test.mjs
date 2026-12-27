import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '..');
const m1 = fs.readFileSync(path.join(ROOT, 'migrations/0001_v12_catalog.sql'), 'utf8');
const m2 = fs.readFileSync(path.join(ROOT, 'migrations/0002_price_history.sql'), 'utf8');
const m3 = fs.readFileSync(path.join(ROOT, 'migrations/0003_search_fts5.sql'), 'utf8');
const m4 = fs.readFileSync(path.join(ROOT, 'migrations/0004_fts5_version.sql'), 'utf8');

function getFtsColumns(db) {
  return db
    .prepare('PRAGMA table_info(catalog_fts)')
    .all()
    .map((r) => r.name);
}

test('NEW-08: fresh DB migration 0001 -> 0002 -> 0003 -> 0004 with trigram FTS5 and version rollback', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(m1);
    db.exec(m2);
    db.exec(m3);
    assert.deepEqual(getFtsColumns(db), ['appid', 'name_norm', 'name_zh', 'aliases'], '0003 must have legacy 4-col schema');

    db.exec(m4);
    assert.deepEqual(
      getFtsColumns(db),
      ['version', 'appid', 'name_norm', 'name_zh', 'aliases'],
      '0004 must upgrade catalog_fts to include version column',
    );

    const insFts = db.prepare('INSERT INTO catalog_fts (version, appid, name_norm, name_zh, aliases) VALUES (?, ?, ?, ?, ?)');
    insFts.run('v1', 2050650, 'resident evil 4', '生化危机4', 're4');
    insFts.run('v2', 2050650, 'resident evil 4', '生化危机4 重制版', 're4 remake');
    insFts.run('v2', 1091500, 'cyberpunk 2077', '赛博朋克 2077', '2077 cp2077');

    // Trigram substring search scoped strictly to active version
    const hits = db
      .prepare('SELECT appid, name_zh FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ?')
      .all('"cyberpunk"', 'v2');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].appid, 1091500);

    // Atomic rollback: delete v2 rows, v1 remains intact
    db.prepare('DELETE FROM catalog_fts WHERE version = ?').run('v2');
    const afterRollback = db.prepare('SELECT version, appid FROM catalog_fts').all();
    assert.equal(afterRollback.length, 1);
    assert.equal(afterRollback[0].version, 'v1');
  } finally {
    db.close();
  }
});

test('NEW-08: legacy DB (0003 with existing data) upgrades cleanly via 0004 with zero data loss', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(m1);
    db.exec(m2);
    db.exec(m3);

    // Seed legacy data before applying 0004
    db.prepare(
      'INSERT INTO catalog_apps (version, appid, name, name_norm, name_zh, aliases, app_type) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('v1.2', 2050650, 'Resident Evil 4', 'resident evil 4', '生化危机4', 're4', 'game');
    db.prepare(
      'INSERT INTO price_snapshots (appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, promo_ends_at, source_url, source_kind, is_estimated, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
    ).run(2050650, 'sub/1', 'CN', 'CNY', 19800, 19800, 0, null, 'https://store.steampowered.com/', 'curated', '2026-12-01T00:00:00Z');
    db.prepare(
      'INSERT INTO price_history_stats (offer_id, region, appid, currency, tracking_started_at, low_price_minor, low_recorded_at, high_price_minor, latest_price_minor, latest_recorded_at, latest_discount_percent, sample_count, promo_change_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('sub/1', 'CN', 2050650, 'CNY', '2026-12-01T00:00:00Z', 19800, '2026-12-01T00:00:00Z', 19800, 19800, '2026-12-01T00:00:00Z', 0, 1, 0);
    db.prepare('INSERT INTO catalog_fts (appid, name_norm, name_zh, aliases) VALUES (?, ?, ?, ?)').run(
      2050650,
      'resident evil 4',
      '生化危机4',
      're4',
    );

    // Apply 0004 upgrade
    db.exec(m4);

    assert.deepEqual(getFtsColumns(db), ['version', 'appid', 'name_norm', 'name_zh', 'aliases']);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM catalog_apps').get().c, 1, 'catalog_apps must stay intact');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM price_snapshots').get().c, 1, 'price_snapshots must stay intact');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM price_history_stats').get().c, 1, 'price_history_stats must stay intact');

    // Rebuild FTS5 from preserved catalog_apps
    db.exec(
      'INSERT INTO catalog_fts (version, appid, name_norm, name_zh, aliases) SELECT version, appid, name_norm, COALESCE(name_zh, \'\'), COALESCE(aliases, \'\') FROM catalog_apps',
    );
    const rebuilt = db.prepare('SELECT appid FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ?').all('"生化危机"', 'v1.2');
    assert.equal(rebuilt.length, 1);
    assert.equal(rebuilt[0].appid, 2050650);
  } finally {
    db.close();
  }
});

test('NEW-06: real SQLite duplicate-timestamp INSERT OR IGNORE returns changes=0 and protects sample_count', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(m1);
    db.exec(m2);

    const insSnap = db.prepare(
      'INSERT OR IGNORE INTO price_snapshots (appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, promo_ends_at, source_url, source_kind, is_estimated, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
    );
    const upsertStats = db.prepare(
      `INSERT INTO price_history_stats (offer_id, region, appid, currency, tracking_started_at, low_price_minor, low_recorded_at, high_price_minor, latest_price_minor, latest_recorded_at, latest_discount_percent, sample_count, promo_change_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)
       ON CONFLICT(offer_id, region) DO UPDATE SET
         low_price_minor = CASE WHEN excluded.latest_price_minor < price_history_stats.low_price_minor THEN excluded.latest_price_minor ELSE price_history_stats.low_price_minor END,
         latest_price_minor = excluded.latest_price_minor,
         latest_discount_percent = excluded.latest_discount_percent,
         sample_count = price_history_stats.sample_count + 1`,
    );

    const record = (priceMinor, discount, ts) => {
      const r = insSnap.run(2050650, 'sub/100', 'CN', 'CNY', priceMinor, 19800, discount, null, 'https://store.steampowered.com/', 'curated', ts);
      if (r.changes === 0) return;
      upsertStats.run('sub/100', 'CN', 2050650, 'CNY', ts, priceMinor, ts, priceMinor, priceMinor, ts, discount);
    };

    record(19800, 0, '2026-12-27T00:00:00Z');
    record(19800, 0, '2026-12-27T00:00:00Z'); // Duplicate timestamp!
    record(14850, 25, '2026-12-27T06:00:00Z');

    const stats = db.prepare('SELECT sample_count, low_price_minor, latest_price_minor FROM price_history_stats WHERE offer_id = ?').get('sub/100');
    assert.equal(stats.sample_count, 2, 'duplicate timestamp must NOT inflate sample_count');
    assert.equal(stats.low_price_minor, 14850);
    assert.equal(stats.latest_price_minor, 14850);
  } finally {
    db.close();
  }
});
