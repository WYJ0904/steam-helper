// Fast batched versioned local D1/SQLite catalog importer with shrinkage guard, alias enrichment & rollback.
// Usage:
//   node scripts/import-index.mjs --seed=path/to/candidates.json [--version=v-seed-1]
//   node scripts/import-index.mjs --file=path/to/games-002.json [--enrich-seed=path/to/candidates.json] [--version=v-full-1] [--allow-shrink]
//   node scripts/import-index.mjs --rollback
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

function runD1SqlFile(sqlFile) {
  const wranglerBin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  execFileSync(wranglerBin, ['d1', 'execute', 'DB', '--local', `--file="${sqlFile}"`], {
    cwd: rootDir,
    stdio: 'pipe',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function queryD1Json(sql) {
  const wranglerBin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  const out = execFileSync(wranglerBin, ['d1', 'execute', 'DB', '--local', '--json', `--command="${sql.replace(/"/g, '\\"')}"`], {
    cwd: rootDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const parsed = JSON.parse(out);
  return parsed?.[0]?.results ?? [];
}

const args = process.argv.slice(2);
const isRollback = args.includes('--rollback');
const allowShrink = args.includes('--allow-shrink');
const seedArg = args.find((a) => a.startsWith('--seed='))?.slice(7);
const fileArg = args.find((a) => a.startsWith('--file='))?.slice(7);
const enrichArg = args.find((a) => a.startsWith('--enrich-seed='))?.slice(14);
const versionArg = args.find((a) => a.startsWith('--version='))?.slice(10);

runD1SqlFile(path.join(rootDir, 'migrations', '0001_v12_catalog.sql'));

if (isRollback) {
  const metaRows = queryD1Json('SELECT key, value FROM catalog_meta;');
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
  if (!meta.previous_version) {
    console.error('[import-index] No previous_version recorded; cannot rollback.');
    process.exit(1);
  }
  const prevCountRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ${esc(meta.previous_version)};`);
  const prevCount = prevCountRows?.[0]?.c ?? 0;
  const rbFile = path.join(sqlOutDir, `rollback-${Date.now()}.sql`);
  fs.writeFileSync(
    rbFile,
    [
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_version', ${esc(meta.previous_version)});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_version', ${esc(meta.active_version || '')});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('searchable_count', ${esc(String(prevCount))});`,
    ].join('\n'),
  );
  runD1SqlFile(rbFile);
  console.log(`[import-index] Rolled back active_version from ${meta.active_version} -> ${meta.previous_version} (${prevCount} rows).`);
  process.exit(0);
}

const sourcePath = seedArg || fileArg;
if (!sourcePath) {
  console.error('Usage: node scripts/import-index.mjs --seed=FILE | --file=FILE [--enrich-seed=SEED] | --rollback');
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

// Clear target staging version first
const prepFile = path.join(sqlOutDir, `prep-${newVersion}.sql`);
fs.writeFileSync(prepFile, `DELETE FROM catalog_apps WHERE version = ${esc(newVersion)};\n`, 'utf8');
runD1SqlFile(prepFile);

// Write & execute in chunks
let fileIdx = 0;
for (let start = 0; start < uniqueItems.length; start += CHUNK_FILES_LIMIT) {
  fileIdx++;
  const slice = uniqueItems.slice(start, start + CHUNK_FILES_LIMIT);
  const lines = ['BEGIN TRANSACTION;'];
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
  lines.push('COMMIT;');
  const partFile = path.join(sqlOutDir, `part-${newVersion}-${fileIdx}.sql`);
  fs.writeFileSync(partFile, lines.join('\n'), 'utf8');
  runD1SqlFile(partFile);
  console.log(`[import-index] Imported chunk ${fileIdx}: ${Math.min(start + CHUNK_FILES_LIMIT, uniqueItems.length)} / ${uniqueItems.length}`);
}

// Atomic switch of active_version pointer AFTER all chunks verified
const countRows = queryD1Json(`SELECT COUNT(*) AS c FROM catalog_apps WHERE version = ${esc(newVersion)};`);
const actualCount = Number(countRows?.[0]?.c ?? 0);
if (actualCount < uniqueItems.length * 0.99) {
  throw new Error(`Row count mismatch after import: expected ${uniqueItems.length}, got ${actualCount}`);
}

const switchFile = path.join(sqlOutDir, `switch-${newVersion}.sql`);
const switchLines = [];
if (meta.active_version && meta.active_version !== newVersion) {
  switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_version', ${esc(meta.active_version)});`);
}
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_version', ${esc(newVersion)});`);
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('searchable_count', ${esc(String(actualCount))});`);
switchLines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('last_sync_at', ${esc(new Date().toISOString())});`);
fs.writeFileSync(switchFile, switchLines.join('\n'), 'utf8');
runD1SqlFile(switchFile);

console.log(`[import-index] OK: switched active_version -> ${newVersion} (${actualCount} unique apps verified).`);
