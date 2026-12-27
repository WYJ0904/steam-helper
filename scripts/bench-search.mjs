#!/usr/bin/env node
// Read-only benchmark of the 211,123-game local D1 SQLite search index query plans & latency.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const dir = path.join(ROOT, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
if (files.length === 0) throw new Error('No local D1 SQLite file found');
const dbPath = path.join(dir, files[0]);
const db = new DatabaseSync(dbPath, { readOnly: true });

const version = db.prepare('SELECT value FROM catalog_meta WHERE key = ?').get('active_version')?.value;
const totalRows = db.prepare('SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ?').get(version).c;
const allRows = db.prepare('SELECT COUNT(*) AS c FROM catalog_apps').get().c;
const versions = db.prepare('SELECT version, COUNT(*) AS c FROM catalog_apps GROUP BY version').all();
const indexes = db
  .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'catalog_apps'")
  .all();
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
  .all()
  .map((r) => r.name);

console.log(JSON.stringify({
  dbFileBytes: fs.statSync(dbPath).size,
  activeVersion: version,
  activeRows: totalRows,
  allRowsIncludingOldVersions: allRows,
  versions,
  tables,
  indexes: indexes.map((i) => ({ name: i.name, sql: i.sql })),
}, null, 2));

const queries = [
  {
    label: 'exact_norm',
    sql: 'SELECT appid, name FROM catalog_apps WHERE version = ? AND name_norm = ? LIMIT 20',
    params: [version, 'resident evil 4'],
  },
  {
    label: 'prefix_norm_common',
    sql: 'SELECT appid, name FROM catalog_apps WHERE version = ? AND name_norm >= ? AND name_norm < ? ORDER BY name_norm ASC LIMIT 20',
    params: [version, 'resident evil', 'resident evim'],
  },
  {
    label: 'prefix_norm_rare',
    sql: 'SELECT appid, name FROM catalog_apps WHERE version = ? AND name_norm >= ? AND name_norm < ? ORDER BY name_norm ASC LIMIT 20',
    params: [version, 'cyberpunk 2077', 'cyberpunk 2078'],
  },
  {
    label: 'like_substring_hit',
    sql: "SELECT appid, name FROM catalog_apps WHERE version = ? AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\') LIMIT 20",
    params: [version, '%cyberpunk%', '%cyberpunk%', '%cyberpunk%'],
  },
  {
    label: 'like_substring_miss_worstcase',
    sql: "SELECT appid, name FROM catalog_apps WHERE version = ? AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\') LIMIT 20",
    params: [version, '%xyznonexistent999%', '%xyznonexistent999%', '%xyznonexistent999%'],
  },
  {
    label: 'appid_point',
    sql: 'SELECT appid, name FROM catalog_apps WHERE version = ? AND appid = ? LIMIT 1',
    params: [version, 2050650],
  },
];

// Optional FTS5 check if present
if (tables.includes('catalog_fts')) {
  queries.push({
    label: 'fts5_match_cyberpunk',
    sql: 'SELECT appid, name FROM catalog_fts WHERE catalog_fts MATCH ? LIMIT 20',
    params: ['cyberpunk*'],
  });
  queries.push({
    label: 'fts5_match_miss',
    sql: 'SELECT appid, name FROM catalog_fts WHERE catalog_fts MATCH ? LIMIT 20',
    params: ['xyznonexistent999*'],
  });
}

console.log('\n--- Query Plan & Latency (10 runs median) ---');
for (const q of queries) {
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params).map((r) => r.detail);
  const times = [];
  let rowCount = 0;
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const rows = db.prepare(q.sql).all(...q.params);
    times.push(performance.now() - t0);
    rowCount = rows.length;
  }
  times.sort((a, b) => a - b);
  const medianMs = times[Math.floor(times.length / 2)].toFixed(2);
  const p95Ms = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)].toFixed(2);
  console.log(`${q.label.padEnd(30)} rows=${String(rowCount).padStart(2)}  median=${medianMs.padStart(6)}ms  max=${p95Ms.padStart(6)}ms  plan=${JSON.stringify(plan)}`);
}

db.close();
