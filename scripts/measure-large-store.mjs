import { cases, evidenceDir } from './large-store-cases.mjs';
import fs from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:8796';
const folder = evidenceDir + '/metrics-' + (process.argv[2] ?? 'local');
fs.mkdirSync(folder, { recursive: true });
const rows = [];
async function sample(key, route) {
  const file = folder + '/' + key + '.json';
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  await pause(1800);
  const start = Date.now();
  const res = await fetch(base + route, { signal: AbortSignal.timeout(50000) });
  const raw = await res.text();
  const elapsed = Date.now() - start;
  const json = JSON.parse(raw);
  const meta = {
    elapsed,
    status: res.status,
    seen: new Date(start).toISOString(),
    cache: json.payload?.cache,
    scope: json.game?.storeScope?.verifiedIds?.length,
    layer: json.payload?.cacheLayer,
    offers: json.game?.offers?.length,
    dynamic: json.game?.deferredDlcIds?.length,
    top: json.results?.[0]?.appid,
    bytes: Buffer.byteLength(raw),
  };
  fs.writeFileSync(file, JSON.stringify(meta));
  if (json.game) fs.writeFileSync(folder + '/' + key + '.body.json', raw);
  if (!res.ok) throw new Error(res.status + ' ' + route);
  return meta;
}
for (const { id, query } of cases) {
  const search = await sample(id + '-search', '/api/search?q=' + encodeURIComponent(query) + '&region=CN');
  const detail = await sample(id + '-detail', '/api/games/' + id + '?region=CN');
  rows.push({ id, search, detail });
  console.log(id, search.elapsed, search.top === id, detail.elapsed, detail.cache, detail.offers, detail.scope);
}
fs.writeFileSync(folder + '/summary.json', JSON.stringify(rows, null, 2));
