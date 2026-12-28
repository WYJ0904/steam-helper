// Fast batched versioned local/remote D1 catalog importer with FTS5 sync, shrinkage guard, alias enrichment & rollback.
// Usage:
//   node scripts/import-index.mjs --seed=path/to/candidates.json [--version=v-seed-1] [--remote] [--env=production]
//   node scripts/import-index.mjs --file=path/to/games-002.json [--enrich-seed=path/to/candidates.json] [--version=v-full-1] [--allow-shrink] [--remote] [--env=production]
//   node scripts/import-index.mjs --rebuild-fts [--version=v-full-1] [--remote] [--env=production]
//   node scripts/import-index.mjs --rollback [--remote] [--env=production]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sqlOutDir = path.join(__dirname, 'generated-sql');
fs.mkdirSync(sqlOutDir, { recursive: true });

function esc(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(Math.trunc(val)) : 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

function norm(s) {
  return String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

const args = process.argv.slice(2);
const isRemote = args.includes('--remote');
const envArg = args.find((a) => a.startsWith('--env='))?.slice(6) || (isRemote ? 'production' : '');
const dbArg = args.find((a) => a.startsWith('--db='))?.slice(5) || 'DB';
if (![dbArg, envArg].every((value) => /^[a-zA-Z0-9_-]*$/.test(value))) {
  throw new Error('Use a binding and environment name containing letters, numbers, underscores or hyphens');
}
const isRollback = args.includes('--rollback');
const isRebuildFts = args.includes('--rebuild-fts');
const allowShrink = args.includes('--allow-shrink');
const seedArg = args.find((a) => a.startsWith('--seed='))?.slice(7);
const fileArg = args.find((a) => a.startsWith('--file='))?.slice(7);
const enrichArg = args.find((a) => a.startsWith('--enrich-seed='))?.slice(14);
const versionArg = args.find((a) => a.startsWith('--version='))?.slice(10);

function checkVersion(version) {
  if (!/^[a-zA-Z0-9_.-]+$/.test(version)) throw new Error('Invalid catalog version');
}
if (versionArg) checkVersion(versionArg);

function targetFlags() {
  const flags = [];
  if (envArg) flags.push('--env', envArg);
  flags.push(isRemote ? '--remote' : '--local');
  return flags;
}

function runD1SqlFile(sqlFile) {
  const wranglerBin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  execFileSync(wranglerBin, ['d1', 'execute', dbArg, ...targetFlags(), `--file=${path.relative(rootDir, sqlFile)}`], {
    cwd: rootDir,
    stdio: 'pipe',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function queryD1Json(sql) {
  const wranglerBin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  const tmpFile = path.join(sqlOutDir, `query-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    const out = execFileSync(wranglerBin, ['d1', 'execute', dbArg, ...targetFlags(), '--json', `--file=${path.relative(rootDir, tmpFile)}`], {
      cwd: rootDir,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      maxBuffer: 32 * 1024 * 1024,
    });
    const parsed = JSON.parse(out);
    return parsed?.[0]?.results ?? [];
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

function ensureMigrations() {
  runD1SqlFile(path.join(rootDir, 'migrations', '0001_v12_catalog.sql'));
  runD1SqlFile(path.join(rootDir, 'migrations', '0002_price_history.sql'));
  runD1SqlFile(path.join(rootDir, 'migrations', '0003_search_fts5.sql'));
  const cols = queryD1Json('PRAGMA table_info(catalog_fts);').map((r) => r.name);
  if (!cols.includes('version')) {
    runD1SqlFile(path.join(rootDir, 'migrations', '0004_fts5_version.sql'));
  }
}

function rebuildFtsForVersion(targetVersion) {
  checkVersion(targetVersion);
  const ftsFile = path.join(sqlOutDir, `fts-${targetVersion}-${Date.now()}.sql`);
  fs.writeFileSync(
    ftsFile,
    [
      `DELETE FROM catalog_fts WHERE version = ${esc(targetVersion)};`,
      `INSERT INTO catalog_fts (version, appid, name_norm, name_zh, aliases) SELECT version, appid, COALESCE(name_norm, ''), COALESCE(name_zh, ''), COALESCE(aliases, '') FROM catalog_apps WHERE version = ${esc(targetVersion)};`,
    ].join('\n'),
    'utf8',
  );
  runD1SqlFile(ftsFile);
  const ftsCountRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_fts WHERE version = ${esc(targetVersion)};`);
  const appCountRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ${esc(targetVersion)};`);
  const ftsCount = Number(ftsCountRows?.[0]?.c ?? 0);
  const appCount = Number(appCountRows?.[0]?.c ?? 0);
  if (ftsCount !== appCount) {
    throw new Error(`FTS5 row count mismatch for ${targetVersion}: fts=${ftsCount}, apps=${appCount}`);
  }
  return ftsCount;
}

console.log(`[import-index] Target: db=${dbArg} mode=${isRemote ? 'remote' : 'local'} env=${envArg || '(default)'}`);
ensureMigrations();

if (isRollback) {
  const metaRows = queryD1Json('SELECT key, value FROM catalog_meta;');
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
  if (!meta.previous_version) {
    console.error('[import-index] No previous_version recorded; cannot rollback.');
    process.exit(1);
  }
  const prevCountRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ${esc(meta.previous_version)};`);
  const prevCount = Number(prevCountRows?.[0]?.c ?? 0);
  if (prevCount === 0) {
    console.error(`[import-index] previous_version=${meta.previous_version} has 0 rows in catalog_apps; refusing rollback.`);
    process.exit(1);
  }
  const prevFtsRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_fts WHERE version = ${esc(meta.previous_version)};`);
  const prevFtsCount = Number(prevFtsRows?.[0]?.c ?? 0);
  const nextFtsVersion = prevFtsCount === prevCount ? meta.previous_version : '';

  const rbFile = path.join(sqlOutDir, `rollback-${Date.now()}.sql`);
  fs.writeFileSync(
    rbFile,
    [
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_version', ${esc(meta.previous_version)});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_version', ${esc(meta.active_version || '')});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('fts_version', ${esc(nextFtsVersion)});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_fts_version', ${esc(meta.fts_version || '')});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('searchable_count', ${esc(String(prevCount))});`,
    ].join('\n'),
  );
  runD1SqlFile(rbFile);
  console.log(
    `[import-index] Rolled back active_version ${meta.active_version} -> ${meta.previous_version} (${prevCount} rows, fts_version=${nextFtsVersion || '(fallback LIKE)'}).`,
  );
  process.exit(0);
}

if (isRebuildFts) {
  const metaRows = queryD1Json('SELECT key, value FROM catalog_meta;');
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
  const targetVersion = versionArg || meta.active_version;
  if (!targetVersion) {
    console.error('[import-index] No target or active_version found for --rebuild-fts.');
    process.exit(1);
  }
  const ftsCount = rebuildFtsForVersion(targetVersion);
  const swFile = path.join(sqlOutDir, `fts-switch-${targetVersion}-${Date.now()}.sql`);
  const lines = [];
  if (meta.fts_version && meta.fts_version !== targetVersion) {
    lines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_fts_version', ${esc(meta.fts_version)});`);
  }
  lines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('fts_version', ${esc(targetVersion)});`);
  fs.writeFileSync(swFile, lines.join('\n'), 'utf8');
  runD1SqlFile(swFile);
  console.log(`[import-index] OK: rebuilt catalog_fts for ${targetVersion} (${ftsCount} rows) and set fts_version.`);
  process.exit(0);
}

const sourcePath = seedArg || fileArg;
if (!sourcePath) {
  console.error('Usage: node scripts/import-index.mjs --seed=FILE | --file=FILE [--enrich-seed=SEED] | --rebuild-fts | --rollback [--remote] [--env=production]');
  process.exit(2);
}

const enrichMap = new Map();
if (enrichArg) {
  const enrichRaw = JSON.parse(fs.readFileSync(enrichArg, 'utf8'));
  for (const c of enrichRaw) {
    if (Number.isInteger(c.appid)) {
      enrichMap.set(c.appid, {
        name_zh: c.zhHint || null,
        aliases: Array.isArray(c.aliases) ? norm(c.aliases.join(' ')) : null,
        status: c.batch === 'baseline' ? 'curated' : 'identity_only',
      });
    }
  }
}

const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
let items = [];
if (seedArg) {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Seed file must be a non-empty array');
  items = raw.map((c) => ({
    appid: c.appid,
    name: c.nameHint || c.zhHint || String(c.appid),
    name_zh: c.zhHint || null,
    aliases: Array.isArray(c.aliases) ? norm(c.aliases.join(' ')) : null,
    app_type: 'game',
    last_modified: null,
    price_change_number: null,
    status: c.batch === 'baseline' ? 'curated' : 'identity_only',
  }));
} else {
  if (!Array.isArray(raw?.items) || raw.items.length === 0) throw new Error('Sync snapshot has empty items');
  items = raw.items.map((r) => {
    const enr = enrichMap.get(r.appid);
    return {
      appid: r.appid,
      name: r.name,
      name_zh: enr?.name_zh ?? null,
      aliases: enr?.aliases ?? null,
      app_type: raw.type === 'dlc' ? 'dlc' : 'game',
      last_modified: r.last_modified ?? null,
      price_change_number: r.price_change_number ?? null,
      status: enr?.status ?? 'synced',
    };
  });
}

const metaRows = queryD1Json('SELECT key, value FROM catalog_meta;');
const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
const currentCount = Number(meta.searchable_count || 0);
if (currentCount > 0 && items.length < currentCount * 0.7 && !allowShrink) {
  console.error(
    `[import-index] ABORTED: new batch (${items.length}) shrunk >30% compared to active (${currentCount}).`,
  );
  process.exit(1);
}

const newVersion = versionArg || `v-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const CHUNK_ROWS = 400; // rows per multi-row INSERT
const CHUNK_FILES_LIMIT = 40000; // rows per SQL file to stay fast and low-memory

// Deduplicate first
const uniqueItems = [];
const seen = new Set();
for (const it of items) {
  if (!Number.isInteger(it.appid) || it.appid <= 0 || seen.has(it.appid)) continue;
  seen.add(it.appid);
  uniqueItems.push(it);
}

// Clear target staging version first (both catalog_apps and catalog_fts)
const prepFile = path.join(sqlOutDir, `prep-${newVersion}.sql`);
fs.writeFileSync(
  prepFile,
  `DELETE FROM catalog_apps WHERE version = ${esc(newVersion)};\nDELETE FROM catalog_fts WHERE version = ${esc(newVersion)};\n`,
  'utf8',
);
runD1SqlFile(prepFile);

// Write & execute in chunks
let fileIdx = 0;
for (let start = 0; start < uniqueItems.length; start += CHUNK_FILES_LIMIT) {
  fileIdx++;
  const slice = uniqueItems.slice(start, start + CHUNK_FILES_LIMIT);
  const lines = isRemote ? [] : ['BEGIN TRANSACTION;'];
  for (let i = 0; i < slice.length; i += CHUNK_ROWS) {
    const sub = slice.slice(i, i + CHUNK_ROWS);
    const values = sub
      .map(
        (it) =>
          `(${esc(newVersion)},${esc(it.appid)},${esc(it.name)},${esc(norm(it.name))},${esc(it.name_zh)},${esc(it.aliases)},${esc(it.app_type)},${esc(it.last_modified)},${esc(it.price_change_number)},${esc(it.status)})`,
      )
      .join(',');
    lines.push(
      `INSERT OR IGNORE INTO catalog_apps (version, appid, name, name_norm, name_zh, aliases, app_type, last_modified, price_change_number, status) VALUES ${values};`,
    );
  }
  if (!isRemote) lines.push('COMMIT;');
  const partFile = path.join(sqlOutDir, `part-${newVersion}-${fileIdx}.sql`);
  fs.writeFileSync(partFile, lines.join('\n'), 'utf8');
  runD1SqlFile(partFile);
  console.log(`[import-index] Imported chunk ${fileIdx}: ${Math.min(start + CHUNK_FILES_LIMIT, uniqueItems.length)} / ${uniqueItems.length}`);
}

// Verify row count & build versioned FTS5 BEFORE switching active pointers
const countRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ${esc(newVersion)};`);
const actualCount = Number(countRows?.[0]?.c ?? 0);
if (actualCount < uniqueItems.length * 0.99) {
  throw new Error(`Row count mismatch after import: expected ${uniqueItems.length}, got ${actualCount}`);
}
const ftsCount = rebuildFtsForVersion(newVersion);

// Atomic switch of active_version & fts_version pointers AFTER all chunks & FTS5 verified
const switchFile = path.join(sqlOutDir, `switch-${newVersion}.sql`);
const switchLines = [];
if (meta.active_version && meta.active_version !== newVersion) {
  switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_version', ${esc(meta.active_version)});`);
}
if (meta.fts_version && meta.fts_version !== newVersion) {
  switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_fts_version', ${esc(meta.fts_version)});`);
}
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_version', ${esc(newVersion)});`);
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('fts_version', ${esc(newVersion)});`);
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('searchable_count', ${esc(String(actualCount))});`);
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('last_sync_at', ${esc(new Date().toISOString())});`);
fs.writeFileSync(switchFile, switchLines.join('\n'), 'utf8');
runD1SqlFile(switchFile);

console.log(`[import-index] OK: switched active_version & fts_version -> ${newVersion} (${actualCount} apps, ${ftsCount} FTS5 rows).`);
