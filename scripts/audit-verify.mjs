// Independent Steam Store cross-checks. No raw Store data is committed.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, readdirSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
const root = 'scripts/snapshots/v2';
const dir = root + '/verify';
mkdirSync(dir, { recursive: true });
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const stage = Number(process.argv.find((x) => x.startsWith('--stage='))?.slice(8) ?? 1000);
assert([50, 200, 1000, 1100, 1200].includes(stage));
const index = new Map(
  readdirSync(root)
    .filter((f) => /^[A-Z]{2}-\d+.json$/.test(f))
    .map((f) => [Number(f.slice(3, -5)), f]),
);
const rows = read('scripts/audit-sample.json')
  .slice(0, stage)
  .map((id) => read(root + '/' + index.get(id)));
const live = process.argv.includes('--fetch');
let calls = 0;
const cc = (r) => (r === 'EU' ? 'de' : r.toLowerCase());
const cur = { CN: 'CNY', US: 'USD', TW: 'TWD', JP: 'JPY', GB: 'GBP', HK: 'HKD', EU: 'EUR' };
async function get(key, path, html = false) {
  const file = dir + '/' + key + '.gz';
  if (existsSync(file)) return JSON.parse(gunzipSync(readFileSync(file))).data;
  if (!live) return;
  for (let i = 0; i < 3; i++) {
    if (++calls > 260) throw Error('Stop at request limit');
    await wait(2400 * 2 ** i);
    try {
      const res = await fetch('https://store.steampowered.com' + path, {
        redirect: 'manual',
        signal: AbortSignal.timeout(16000),
      });
      if (res.status === 429) {
        const h = res.headers.get('retry-after');
        const ms = h ? (/^\d+$/.test(h) ? Number(h) * 1000 : Date.parse(h) - Date.now()) : 60000;
        if (i || !Number.isFinite(ms) || ms > 120000) throw Error('Steam rate limit');
        await wait(Math.max(ms, 60000));
        continue;
      }
      if (res.status >= 500) continue;
      const data = res.ok ? (html ? await res.text() : await res.json()) : { http: res.status };
      writeFileSync(file + '.tmp', gzipSync(JSON.stringify({ observedAt: Date.now(), path, data })));
      renameSync(file + '.tmp', file);
      return data;
    } catch (e) {
      if (e.message === 'Steam rate limit' || i === 2) throw e;
    }
  }
  throw Error('Upstream unavailable');
}
const totals = {};
const add = (k) => (totals[k] = (totals[k] ?? 0) + 1);
const differences = [];
for (const r of Object.keys(cur)) {
  const group = rows.filter((x) => x.region === r);
  for (let i = 0; i < group.length; i += 10) {
    const batch = group.slice(i, i + 10);
    const ids = batch.map((x) => x.item.id).join(',');
    const prices = await get(
      'ref-' + r + '-' + ids,
      '/api/appdetails?appids=' + ids + '&cc=' + cc(r) + '&l=schinese&filters=price_overview',
    );
    for (const { item } of batch) {
      const p = prices?.[item.id]?.data?.price_overview;
      const best = item.best_purchase_option;
      if (!p || !best || !Number(best.final_price_in_cents)) {
        add('notComparable');
        continue;
      }
      if (p.currency === cur[r] && Number(best.final_price_in_cents) === p.final) add('referenceMatch');
      else {
        add('referenceMismatch');
        if (
          best.bundleid &&
          p.currency === cur[r] &&
          item.purchase_options?.some((o) => o.packageid && Number(o.final_price_in_cents) === p.final)
        )
          add('distinctPackageAndBundle');
        differences.push([r, item.id, p.currency, p.final, best.final_price_in_cents]);
      }
    }
  }
  console.log('through', r, calls);
}
const seen = new Set();
for (const { item: x, region: r } of rows.slice(0, 50)) {
  if (!x.visible) continue;
  const app = await get('app-' + x.id, '/api/appdetails?appids=' + x.id + '&cc=cn&l=schinese');
  if (app?.[x.id]?.data?.steam_appid === x.id) add('identity');
  const options = x.purchase_options ?? [];
  for (const p of [
    options.find((o) => o.packageid && Number(o.final_price_in_cents) > 0),
    options.find((o) => o.bundleid),
  ]) {
    if (!p) continue;
    const key = p.packageid ? 'sub-' + p.packageid : 'bundle-' + p.bundleid;
    if (seen.has(key)) continue;
    seen.add(key);
    const entries = x.included_items?.[p.packageid ? 'included_packages' : 'included_bundles'];
    const ids = entries?.find((o) => o.id === (p.packageid || p.bundleid))?.included_appids;
    let actual, amount;
    if (p.packageid) {
      const json = await get(key, '/api/packagedetails?packageids=' + p.packageid + '&cc=cn&l=schinese');
      const d = json?.[p.packageid]?.data;
      actual = d?.apps?.map((a) => a.id);
      if (d?.price?.currency === cur[r]) amount = d.price.final;
    } else {
      const html = await get(key, '/bundle/' + p.bundleid + '/?cc=cn&l=schinese', true);
      const encoded = typeof html === 'string' && html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
      if (encoded) {
        const bundle = JSON.parse(encoded.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
        actual = bundle.m_rgItems?.flatMap((o) => o.m_rgIncludedAppIDs ?? []);
        amount = bundle.m_rgItems?.reduce((sum, o) => sum + o.m_nFinalPriceWithBundleDiscount, 0);
        const flag = bundle.m_bMustPurchaseAsSet;
        if ([0, 1, true, false].includes(flag) && Boolean(flag) === p.must_purchase_as_set) add('ruleMatch');
        else {
          add('ruleAmbiguous');
          differences.push([key, 'rule', flag, p.must_purchase_as_set]);
        }
      }
    }
    if (!actual?.length || !ids?.length) {
      add('membershipMissing');
      continue;
    }
    const same = (a, b) => a.every((id) => b.includes(id)) && b.every((id) => a.includes(id));
    if (same(actual, ids)) add('membershipMatch');
    else {
      add('membershipMismatch');
      differences.push([key, 'members', actual.length, ids.length]);
    }
    if (amount === Number(p.final_price_in_cents)) add('amountMatch');
    else {
      add('amountMismatch');
      differences.push([key, 'price', amount, p.final_price_in_cents]);
    }
  }
}
console.log({ stage, calls, totals, differences });
