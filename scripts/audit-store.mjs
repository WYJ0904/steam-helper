// Run once per round: --stage=50, 200 or 1000. Raw responses stay outside Git.
// node --use-env-proxy scripts/audit-store.mjs --stage=50 --fetch
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';
const root = 'scripts/snapshots/v2';
mkdirSync(root, { recursive: true });
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => {
  writeFileSync(path + '.tmp', JSON.stringify(value));
  renameSync(path + '.tmp', path);
};
const stage = Number(process.argv.find((x) => x.startsWith('--stage='))?.slice(8) ?? 50);
assert([50, 200, 1000, 1100, 1200].includes(stage));
const samplePath = 'scripts/audit-sample.json';
if (process.argv.includes('--sample')) {
  assert(!existsSync(samplePath));
  const { items } = read('scripts/snapshots/games-002.json');
  const ids = [
    2050650, 883710, 952060, 1196590, 418370, 254700, 21690, 221040, 304240, 339340, 2208920, 812140, 582160,
    368500, 911400, 3159330, 397540, 49520, 261640, 729040, 1286680, 1659040, 782330, 379720, 1091500, 289070,
    8930, 1295660, 1142710, 594570, 364360, 779340, 1222670, 47890, 281990, 394360, 236850, 1158310, 255710,
    949230, 529340, 292030, 489830, 377160, 1245620, 814380, 1248130, 1085660, 1174180, 990080,
  ];
  assert.equal(ids.length, 50);
  // First add deliberate controls (free, episodic, retired, classic, subscription, early access).
  ids.push(
    8980,
    220,
    10,
    570,
    730,
    440,
    271590,
    3240220,
    359550,
    1172470,
    230410,
    252490,
    440900,
    359320,
    105600,
    480490,
    412020,
    750920,
    227300,
    960090,
    367520,
    1030300,
    1086940,
    1593500,
    2358720,
    550,
    391540,
    632360,
    1145360,
    8870,
    427520,
    1057090,
    2760,
    319630,
    532210,
    239140,
    413150,
    1203220,
    1811260,
    306130,
    39210,
    346110,
    346900,
    504230,
    268910,
    620,
    400,
    70,
    1172620,
    1240440,
  );
  let seed = 20261227;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  // Systematic strata by catalog order (age proxy), price-change history.
  const groups = Array.from({ length: 10 }, () => []);
  for (const [i, item] of items.entries()) {
    if (ids.includes(item.appid)) continue;
    groups[2 * Math.floor((5 * i) / items.length) + Number(!!item.price_change_number)].push(item.appid);
  }
  while (ids.length < 1200) {
    const g = groups[ids.length % groups.length];
    assert(g.length);
    ids.push(g.splice(Math.floor(rnd() * g.length), 1)[0]);
  }
  save(samplePath, ids);
}
const ids = read(samplePath).slice(0, stage);
assert.equal(new Set(ids).size, stage);
const markets = ['CN', 'US', 'JP', 'HK', 'TW', 'GB', 'EU', 'CN', 'CN', 'US'];
const region = (i) => (i < 50 ? 'CN' : markets[Math.floor((i - 50) / 5) % markets.length]);
const cc = (r) => (r === 'EU' ? 'DE' : r);
const file = (id, r) => root + '/' + r + '-' + id + '.json';
let requests = 0;
async function browse(list, r) {
  const params = {
    ids: list.map((appid) => ({ appid })),
    context: { country_code: cc(r), language: 'schinese' },
    data_request: {
      include_all_purchase_options: true,
      include_basic_info: true,
      include_related_items: true,
      include_release: true,
      include_included_items: true,
    },
  };
  const url =
    'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
    encodeURIComponent(JSON.stringify(params));
  for (let n = 0; n < 3; n++) {
    if (++requests > Math.ceil(stage / 5) + 15) throw Error('Request budget reached');
    await pause(1700 * 2 ** n);
    let res;
    try {
      res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const data = (await res.json()).response?.store_items;
        assert(Array.isArray(data));
        for (const appid of list) {
          const item = data.find((x) => x.id === appid && x.item_type === 0);
          if (item) save(file(appid, r), { region: r, observedAt: Date.now(), item });
        }
        return;
      }
    } catch (err) {
      if (n === 2) throw err;
      continue;
    }
    if (res.status === 429) {
      const retry = res.headers.get('retry-after');
      const ms = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 60000;
      if (n || !Number.isFinite(ms) || ms > 120000) throw Error('Rate limited, resume later');
      await pause(Math.max(ms, 60000));
    } else if (res.status < 500) throw Error('Steam HTTP ' + res.status);
  }
  throw Error('Stopped after retries');
}
if (process.argv.includes('--fetch')) {
  for (let i = 0; i < ids.length; i += 5) {
    const r = region(i);
    const missing = ids.slice(i, i + 5).filter((id) => !existsSync(file(id, r)));
    if (missing.length) await browse(missing, r);
    if (i % 50 === 45) console.log({ through: i + 5, requests });
  }
}
const rows = ids
  .map((id, i) => file(id, region(i)))
  .filter(existsSync)
  .map(read);
const counts = (field) =>
  Object.fromEntries([...new Set(rows.map(field))].map((k) => [k, rows.filter((x) => field(x) === k).length]));
console.log({
  stage,
  requests,
  cached: rows.length,
  status: counts((x) => x.item.success),
  regions: counts((x) => x.region),
  visible: rows.filter((x) => x.item.visible).length,
  options: rows.flatMap((x) => x.item.purchase_options ?? []).length,
});
if (rows.length !== stage) process.exitCode = 1;
