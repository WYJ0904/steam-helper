// Extends catalog price refresh to generate validated diff snapshots + optional local/remote D1 switch/rollback.
// Usage:
//   node scripts/refresh-prices.mjs [--apply|--apply-local] [--remote] [--env=production]
//   node scripts/refresh-prices.mjs --rollback [--remote] [--env=production]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const gamesDir = path.join(rootDir, 'src', 'data', 'games');
const snapshotsDir = path.join(__dirname, 'snapshots');
fs.mkdirSync(snapshotsDir, { recursive: true });

const args = process.argv.slice(2);
const isRemote = args.includes('--remote');
const envArg = args.find((a) => a.startsWith('--env='))?.slice(6) || (isRemote ? 'production' : '');
const dbArg = args.find((a) => a.startsWith('--db='))?.slice(5) || 'DB';
const applyTarget = args.includes('--apply') || args.includes('--apply-local');
if (![dbArg, envArg].every((value) => /^[a-zA-Z0-9_-]*$/.test(value))) {
  throw new Error('Use a binding and environment name containing letters, numbers, underscores or hyphens');
}
const isRollback = args.includes('--rollback');

function targetFlags() {
  const flags = [];
  if (envArg) flags.push('--env', envArg);
  flags.push(isRemote ? '--remote' : '--local');
  return flags;
}

function esc(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.trunc(v)) : 'NULL';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function runD1SqlFile(sqlFile) {
  const bin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  execFileSync(bin, ['d1', 'execute', dbArg, ...targetFlags(), `--file=${path.relative(rootDir, sqlFile)}`], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

function queryD1Json(sql) {
  const bin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  const tmpFile = path.join(snapshotsDir, `q-${Date.now()}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    const raw = execFileSync(bin, ['d1', 'execute', dbArg, ...targetFlags(), '--json', `--file=${path.relative(rootDir, tmpFile)}`], {
      cwd: rootDir,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    return JSON.parse(raw)?.[0]?.results ?? [];
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

if (isRollback) {
  const meta = Object.fromEntries(queryD1Json('SELECT key, value FROM catalog_meta;').map((r) => [r.key, r.value]));
  if (!meta.previous_price_version) {
    console.error('[refresh-prices] No previous_price_version found.');
    process.exit(1);
  }
  const rbFile = path.join(snapshotsDir, `price-rollback-${Date.now()}.sql`);
  fs.writeFileSync(
    rbFile,
    [
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_price_version', ${esc(meta.previous_price_version)});`,
      `INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_price_version', ${esc(meta.active_price_version || '')});`,
    ].join('\n'),
  );
  runD1SqlFile(rbFile);
  console.log(`[refresh-prices] Rolled back price version (${isRemote ? 'remote' : 'local'}) -> ${meta.previous_price_version}`);
  process.exit(0);
}

const files = fs.readdirSync(gamesDir).filter((f) => f.endsWith('.json')).sort();
const version = `p-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const diffs = [];

for (const file of files) {
  const game = JSON.parse(fs.readFileSync(path.join(gamesDir, file), 'utf8'));
  for (const offer of game.offers) {
    if (offer.entityKind !== 'sub') continue;
    const url = `https://store.steampowered.com/api/packagedetails?packageids=${offer.steamId}&cc=cn&l=schinese`;
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const json = await res.json();
      const pkg = json?.[String(offer.steamId)]?.data;
      const p = pkg?.price;
      if (!p || p.currency !== 'CNY' || !Number.isSafeInteger(p.final) || p.final < 0) continue;
      const prev = offer.prices?.CN?.priceMinor ?? null;
      diffs.push({
        appid: game.appId,
        offerId: offer.id,
        region: 'CN',
        currency: 'CNY',
        previousMinor: prev,
        fetchedMinor: p.final,
        initialMinor: p.initial ?? null,
        discountPercent: p.discount_percent ?? 0,
        changed: prev !== p.final,
        sourceUrl: url,
      });
    } catch {
      // Skip failed offer; never overwrite with bad/partial data
    }
  }
}

const reportPath = path.join(snapshotsDir, `${version}-report.json`);
fs.writeFileSync(reportPath, JSON.stringify({ version, generatedAt: new Date().toISOString(), count: diffs.length, diffs }, null, 2));
console.log(`[refresh-prices] Wrote diff report: ${path.relative(rootDir, reportPath)} (${diffs.length} verified CN prices, ${diffs.filter((d) => d.changed).length} changed).`);

if (applyTarget && diffs.length > 0) {
  const sqlFile = path.join(snapshotsDir, `${version}.sql`);
  const nowIso = new Date().toISOString();
  const validUntil = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  const lines = isRemote ? [] : ['BEGIN TRANSACTION;'];
  for (const d of diffs) {
    lines.push(
      `INSERT OR REPLACE INTO price_overrides (version, appid, offer_id, region, currency, price_minor, initial_minor, discount_percent, fetched_at, valid_until, source_url) VALUES (${esc(version)}, ${esc(d.appid)}, ${esc(d.offerId)}, 'CN', 'CNY', ${esc(d.fetchedMinor)}, ${esc(d.initialMinor)}, ${esc(d.discountPercent)}, ${esc(nowIso)}, ${esc(validUntil)}, ${esc(d.sourceUrl)});`,
    );
  }
  lines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('previous_price_version', COALESCE((SELECT value FROM catalog_meta WHERE key = 'active_price_version'), ''));`);
  lines.push(`INSERT OR REPLACE INTO catalog_meta (key, value) VALUES ('active_price_version', ${esc(version)});`);
  if (!isRemote) lines.push('COMMIT;');
  fs.writeFileSync(sqlFile, lines.join('\n'));
  runD1SqlFile(sqlFile);
  console.log(`[refresh-prices] Applied ${isRemote ? 'remote' : 'local'} price snapshot: ${version}`);
}
