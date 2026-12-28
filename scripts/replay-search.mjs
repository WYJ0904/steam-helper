// Read-only Worker integration test against an existing D1 SQLite catalog.
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const root = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/';
const sqlite = new DatabaseSync(root + readdirSync(root).find((f) => f.endsWith('.sqlite') && f.length > 30), {
  readOnly: true,
});
const out = 'dist-qa/search-replay.mjs';
await build({ entryPoints: ['worker/index.ts'], outfile: out, format: 'esm', bundle: true, platform: 'browser' });
const worker = (await import('../' + out)).default;
const DB = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let values = [];
    return {
      bind(...args) {
        values = args;
        return this;
      },
      all() {
        return { results: stmt.all(...values) };
      },
      first() {
        return stmt.get(...values);
      },
    };
  },
  batch(list) {
    return list.map((x) => x.all());
  },
};
const sample = JSON.parse(readFileSync('scripts/audit-sample.json'));
const version = sqlite.prepare("select value from catalog_meta where key='active_version'").get().value;
const get = sqlite.prepare('select name from catalog_apps where version=? and appid=?');
const available = sample.map((id) => [id, get.get(version, id)?.name]).filter(([, name]) => name);
const targets = JSON.parse(readFileSync('scripts/search-cases.json'));
for (const [label, queries] of [
  ['fixed', targets],
  ['extended',JSON.parse(readFileSync('scripts/search-extended.json'))],
  ['literal', available.map(([id, q]) => [q, id])],
  [
    'compact',
    available.map(([id, q]) => [q.replace(/[™®©℠\p{P}\s]/gu, ''), id]).filter(([q]) => q.length >= 3),
  ],
]) {
  let top1 = 0,
    top3 = 0,
    top15 = 0,
    miss = [];
  for (const [q, ...expected] of queries) {
    const pending = [];
    const res = await worker.fetch(new Request('https://steam.thewyj.uk/api/search?q=' + encodeURIComponent(q)), {
      DB,
      LIVE_STORE_ENABLED: 'false',
    }, { waitUntil(task) { pending.push(task); } });
    await Promise.all(pending);
    const data = await res.json();
    assert(!data.localFailed, q);
    const hits = data.results.map((x) => x.appid);
    if (expected.includes(hits[0])) top1++;
    if (hits.slice(0, 3).some((id) => expected.includes(id))) top3++;
    if (hits.some((id) => expected.includes(id))) top15++;
    else {
      miss.push(q);
      if(process.argv.includes('--misses'))console.log('MISS', expected[0], get.get(version,expected[0])?.name);
    }
  }
  console.log({ label, n: queries.length, top1, top3, top15, miss: miss.slice(0, 12) });
  if (label==='fixed' || label==='extended') assert.equal(top1,queries.length,label);
}
