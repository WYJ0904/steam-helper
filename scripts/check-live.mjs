import { setTimeout as wait } from 'node:timers/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8788';
const queries = JSON.parse(readFileSync('scripts/search-cases.json'));
const label = process.argv[2];
if (!/^[a-z\d-]+$/.test(label)) throw Error('supply a new evidence label');
const out = 'scripts/snapshots/v2/' + label;
mkdirSync(out, { recursive: true });
const rows = [];
for (const [q, ...targets] of [
  ['/'],
  ['/api/health'],
  ...queries,
  ...[1659040, 782330, 1091500, 289070, 397540, 2050650].map((id) => ['/api/games/' + id + '?region=CN']),
]) {
  const path = targets.length ? '/api/search?region=CN&q=' + encodeURIComponent(q) : q;
  const t = performance.now();
  try {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(45000) });
    const body = await r.text();
    const ms = Math.round(performance.now() - t);
    const data = path === '/' ? {} : JSON.parse(body);
    const ids = data.results?.map((h) => h.appid) ?? [];
    const hit = ids.findIndex((id) => targets.includes(id));
    const row = {
      q,
      ms,
      http: r.status,
      source: data.source ?? data.status,
      top: ids.slice(0, 3),
      rank: targets.length ? (hit < 0 ? null : hit + 1) : undefined,
      direct: data.directInput?.id,
    };
    if (q.startsWith('/api/games/')) writeFileSync(out + '/' + q.split('/')[3].split('?')[0] + '.json', body);
    rows.push(row);
    console.log(row.q, row.http, row.ms, row.rank ?? '-', row.top.join(','), row.source);
  } catch (e) {
    rows.push({ q, error: e.name });
    console.log(q, e.name);
  }
  writeFileSync(out + '/results.json', JSON.stringify({ base, at: new Date(), rows }, null, 2));
  await wait(base.includes('127.0.0.1') ? 50 : 900);
}
console.log({
  total: queries.length,
  top1: rows.filter((x) => x.rank === 1).length,
  top3: rows.filter((x) => x.rank <= 3 && x.rank).length,
  errors: rows.filter((x) => x.error).length,
});
