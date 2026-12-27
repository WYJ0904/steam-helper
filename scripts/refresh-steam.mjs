// Incremental Steam Store price refresher for maintainers.
// Features: rate limiting, per-request timeout, exponential backoff, dry-run diff output.
// Usage: node scripts/refresh-steam.mjs [appId] [--region=CN|US]
// Writes candidate snapshot JSON to scripts/snapshots/ (never silently overwrites reviewed catalogs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const gamesDir = path.join(rootDir, 'src', 'data', 'games');
const snapshotsDir = path.join(__dirname, 'snapshots');

const args = process.argv.slice(2);
const targetAppArg = args.find((a) => /^\d+$/.test(a));
const regionArg = (args.find((a) => a.startsWith('--region='))?.split('=')[1] || 'CN').toUpperCase();
const cc = regionArg === 'US' ? 'us' : 'cn';
const lang = regionArg === 'US' ? 'english' : 'schinese';

const REQUEST_DELAY_MS = 900;
const TIMEOUT_MS = 10000;
const MAX_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJsonWithRetry(url) {
  let attempt = 0;
  while (attempt < MAX_RETRIES) {
    attempt++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'TheWYJ-Steam-Catalog-Refresh/1.0' },
      });
      if (res.status === 429 || res.status >= 500) {
        const waitMs = 1500 * 2 ** (attempt - 1);
        console.warn(`[refresh] HTTP ${res.status} for ${url}, backing off ${waitMs}ms (attempt ${attempt}/${MAX_RETRIES})`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt >= MAX_RETRIES) throw err;
      const waitMs = 1200 * 2 ** (attempt - 1);
      console.warn(`[refresh] Error (${err.message}), retrying in ${waitMs}ms`);
      await sleep(waitMs);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Failed after ${MAX_RETRIES} retries`);
}

async function main() {
  const files = fs
    .readdirSync(gamesDir)
    .filter((f) => f.endsWith('.json'))
    .filter((f) => !targetAppArg || f === `${targetAppArg}.json`)
    .sort();

  if (files.length === 0) {
    console.error('No matching game catalog files found.');
    process.exit(1);
  }

  fs.mkdirSync(snapshotsDir, { recursive: true });
  const nowIso = new Date().toISOString();

  for (const file of files) {
    const game = JSON.parse(fs.readFileSync(path.join(gamesDir, file), 'utf8'));
    console.log(`[refresh] Checking ${game.appId} (${game.nameZh}) region=${regionArg}...`);
    const report = { appId: game.appId, region: regionArg, fetchedAt: nowIso, changes: [] };

    for (const offer of game.offers) {
      if (offer.entityKind !== 'sub') continue;
      const url = `https://store.steampowered.com/api/packagedetails?packageids=${offer.steamId}&cc=${cc}&l=${lang}`;
      try {
        const data = await fetchJsonWithRetry(url);
        const pkg = data?.[String(offer.steamId)]?.data;
        if (!pkg || !pkg.price) {
          report.changes.push({ offerId: offer.id, status: 'missing_price' });
        } else {
          const prev = offer.prices?.[regionArg]?.priceMinor ?? null;
          const next = pkg.price.final;
          if (prev !== next) {
            report.changes.push({
              offerId: offer.id,
              status: 'price_changed',
              previousMinor: prev,
              fetchedMinor: next,
              currency: pkg.price.currency,
              discountPercent: pkg.price.discount_percent,
              sourceUrl: url,
            });
          }
        }
      } catch (err) {
        report.changes.push({ offerId: offer.id, status: 'error', error: err.message });
      }
      await sleep(REQUEST_DELAY_MS);
    }

    const outPath = path.join(snapshotsDir, `${game.appId}-${regionArg}.json`);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`[refresh] Wrote candidate snapshot: ${path.relative(rootDir, outPath)} (${report.changes.length} diff/note item(s))`);
  }
}

main().catch((err) => {
  console.error('[refresh] Fatal:', err.message);
  process.exit(1);
});
