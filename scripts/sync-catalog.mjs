// Server-side Steam directory sync CLI using official IStoreService/GetAppList/v1.
// Usage:
//   set STEAM_WEB_API_KEY in server env (NEVER commit or print value)
//   node scripts/sync-catalog.mjs games-001.json
//   node scripts/sync-catalog.mjs games-002.json games-001.json
//   node scripts/sync-catalog.mjs dlcs-001.json --dlc
// Writes a NEW staging snapshot only; never overwrites an existing file or live index.
import { readFile, writeFile, link, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

const ENDPOINT = 'https://api.steampowered.com/IStoreService/GetAppList/v1/';
const valid = (n) => Number.isInteger(n) && n > 0 && n <= 4294967295;

function normalizeApp(x) {
  if (!valid(x?.appid) || typeof x.name !== 'string') throw new Error('Bad Steam row');
  const title = x.name.trim();
  if (!title) return null;
  return {
    appid: x.appid,
    name: title,
    last_modified: x.last_modified ?? null,
    price_change_number: x.price_change_number ?? null,
  };
}

async function* fetchPages({ key, fetcher, since = 0, cursor = 0, pageSize = 10000, dlc = false, maxPages = 500 }) {
  for (let i = 0; i < maxPages; i++) {
    const args = { include_games: !dlc, include_dlc: dlc, max_results: pageSize, last_appid: cursor };
    if (since) args.if_modified_since = since;
    const uri = new URL(ENDPOINT);
    uri.searchParams.set('input_json', JSON.stringify(args));
    const res = await fetcher(uri, {
      headers: { 'x-webapi-key': key.trim() },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) {
      throw Object.assign(new Error('Steam HTTP ' + res.status), {
        status: res.status,
        retryAfter: res.headers?.get('retry-after'),
      });
    }
    const body = (await res.json())?.response;
    if (!body || (!Array.isArray(body.apps) && !(Object.keys(body).length === 0 || (body.have_more_results === false && body.apps === undefined)))) {
      throw new Error('Unexpected catalog response');
    }
    const raw = body.apps ?? [];
    if (!raw.length) {
      if (body.have_more_results) throw new Error('Empty page with more results');
      return;
    }
    const next = raw[raw.length - 1].appid;
    if (!valid(next) || next <= cursor || raw.some((app, k) => app.appid <= (k ? raw[k - 1].appid : cursor))) {
      throw new Error('Invalid or non-advancing cursor');
    }
    const rows = raw.map(normalizeApp).filter(Boolean);
    yield { rows, cursor: next, skipped: raw.length - rows.length };
    if (body.have_more_results === false) return;
    cursor = next;
  }
  throw new Error('Page limit reached without completion');
}

const args = process.argv.slice(2);
const dlc = args.includes('--dlc');
const [output, previous] = args.filter((x) => x !== '--dlc');
const started = Math.floor(Date.now() / 1000);
const type = dlc ? 'dlc' : 'game';

if (!output || !process.env.STEAM_WEB_API_KEY?.trim()) {
  console.error('Missing STEAM_WEB_API_KEY or output path. Usage: node scripts/sync-catalog.mjs NEW.json [PREVIOUS.json] [--dlc]');
  process.exit(2);
}

const prior = previous ? JSON.parse(await readFile(previous, 'utf8')) : null;
if (
  previous &&
  (!prior?.items?.length || prior.type !== type || !Number.isInteger(prior.started) || prior.started <= 0 || prior.started > started)
) {
  throw new Error('Invalid previous snapshot');
}

const since = prior ? Math.max(0, prior.started - 600) : 0;
const map = new Map(prior?.items.map((x) => [x.appid, x]) ?? []);
let pages = 0;
let changed = 0;
let skipped = 0;

async function fetcher(url, options) {
  for (let n = 0; n < 3; n++) {
    const resp = await fetch(url, { ...options, signal: AbortSignal.timeout(25000) });
    if ((resp.status !== 429 && resp.status < 500) || n === 2) return resp;
    const h = resp.headers.get('retry-after');
    const wait = h ? (/^\d+$/.test(h) ? Number(h) * 1000 : Date.parse(h) - Date.now()) : 0;
    if (!Number.isFinite(wait) || wait > 60000) return resp;
    await pause(Math.max(wait, 1000 * 2 ** n) + Math.floor(Math.random() * 250));
  }
}

for await (const page of fetchPages({ key: process.env.STEAM_WEB_API_KEY, dlc, since, fetcher })) {
  pages++;
  skipped += page.skipped;
  for (const row of page.rows) {
    if (JSON.stringify(map.get(row.appid)) !== JSON.stringify(row)) changed++;
    map.set(row.appid, row);
  }
  await pause(450);
}

if (!map.size) throw new Error('No usable items');
const meta = { type, started, since, pages, changed, skipped, total: map.size };
const tmp = output + '.tmp-' + randomUUID();
try {
  await writeFile(tmp, JSON.stringify({ ...meta, items: [...map.values()].sort((a, b) => a.appid - b.appid) }), { flag: 'wx' });
  await link(tmp, output);
} finally {
  await unlink(tmp).catch(() => {});
}
console.log(JSON.stringify(meta));
