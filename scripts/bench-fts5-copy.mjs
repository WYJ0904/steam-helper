#!/usr/bin/env node
// Benchmarks FTS5 trigram vs current B-tree/LIKE queries on a TEMPORARY COPY of the
// 211,123-row local D1 SQLite database (never modifies the original D1 file!).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const dir = path.join(ROOT, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
if (files.length === 0) throw new Error('No local D1 SQLite file found');
const srcDb = path.join(dir, files[0]);
const tmpDb = path.join(os.tmpdir(), `steam-fts5-bench-${Date.now()}.sqlite`);

try {
  fs.copyFileSync(srcDb, tmpDb);
  const origSize = fs.statSync(tmpDb).size;
  const db = new DatabaseSync(tmpDb);
  const version = db.prepare('SELECT value FROM catalog_meta WHERE key = ?').get('active_version').value;

  const tBuild0 = performance.now();
  // Test full 0003 -> 0004 migration upgrade path on temp copy (never mutates original D1)
  db.exec('DROP INDEX IF EXISTS idx_catalog_apps_appid;');
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
      appid UNINDEXED,
      name_norm,
      name_zh,
      aliases,
      tokenize = 'trigram'
    );
  `);
  db.exec(`
    DROP TABLE IF EXISTS catalog_fts;
    CREATE VIRTUAL TABLE catalog_fts USING fts5(
      version UNINDEXED,
      appid UNINDEXED,
      name_norm,
      name_zh,
      aliases,
      tokenize = 'trigram'
    );
  `);
  db.prepare(`
    INSERT INTO catalog_fts (version, appid, name_norm, name_zh, aliases)
    SELECT version, appid, COALESCE(name_norm, ''), COALESCE(name_zh, ''), COALESCE(aliases, '')
    FROM catalog_apps
    WHERE version = ?
  `).run(version);
  const buildMs = (performance.now() - tBuild0).toFixed(0);
  db.exec('VACUUM;');
  const newSize = fs.statSync(tmpDb).size;

  const cases = [
    ['like_cyberpunk', "SELECT appid, name FROM catalog_apps WHERE version = ? AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\') LIMIT 20", [version, '%cyberpunk%', '%cyberpunk%', '%cyberpunk%']],
    ['fts5_cyberpunk', 'SELECT appid, name_norm FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ? LIMIT 20', ['"cyberpunk"', version]],
    ['like_miss', "SELECT appid, name FROM catalog_apps WHERE version = ? AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\') LIMIT 20", [version, '%xyznonexistent999%', '%xyznonexistent999%', '%xyznonexistent999%']],
    ['fts5_miss', 'SELECT appid, name_norm FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ? LIMIT 20', ['"xyznonexistent999"', version]],
    ['like_midword', "SELECT appid, name FROM catalog_apps WHERE version = ? AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\') LIMIT 20", [version, '%assassin%', '%assassin%', '%assassin%']],
    ['fts5_midword', 'SELECT appid, name_norm FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ? LIMIT 20', ['"assassin"', version]],
    ['fts5_resident', 'SELECT appid, name_norm FROM catalog_fts WHERE catalog_fts MATCH ? AND version = ? LIMIT 20', ['"resident"', version]],
  ];

  const results = [];
  for (const [label, sql, params] of cases) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail);
    const times = [];
    let rowCount = 0;
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const rows = db.prepare(sql).all(...params);
      times.push(performance.now() - t0);
      rowCount = rows.length;
    }
    times.sort((a, b) => a - b);
    results.push({
      label,
      rows: rowCount,
      medianMs: Number(times[5].toFixed(2)),
      maxMs: Number(times[9].toFixed(2)),
      plan,
    });
  }

  console.log(JSON.stringify({
    activeVersion: version,
    origSizeMB: Number((origSize / 1024 / 1024).toFixed(2)),
    afterDropRedundantAndFts5MB: Number((newSize / 1024 / 1024).toFixed(2)),
    deltaMB: Number(((newSize - origSize) / 1024 / 1024).toFixed(2)),
    fts5BuildMs: Number(buildMs),
    results,
  }, null, 2));

  db.close();
} finally {
  if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
}
