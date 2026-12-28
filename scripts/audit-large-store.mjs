import fs from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { roots as ids, evidenceDir } from './large-store-cases.mjs';
const dir = evidenceDir + '/';
fs.mkdirSync(dir, { recursive: true });
const read = (f) => JSON.parse(fs.readFileSync(dir + f + '.json'));
let calls = 0;
async function load(f, url, html = false) {
  const p = dir + f + '.json';
  if (fs.existsSync(p)) return read(f);
  if (!process.argv.includes('--fetch'))
    throw Error('Missing evidence ' + f + '. Use --fetch to explicitly resume.');
  for (let i = 0; i < 3; i++) {
    if (++calls > 160) throw Error('request cap');
    await pause(2200 * 2 ** i);
    let r;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'manual' });
    } catch (e) {
      if (i === 2) throw e;
      continue;
    }
    if (r.status === 429) {
      const h = r.headers.get('retry-after');
      const ms = h ? (/^\d+$/.test(h) ? Number(h) * 1000 : Date.parse(h) - Date.now()) : 60000;
      if (i || !Number.isFinite(ms) || ms > 120000) throw Error('Steam 429 pausing');
      await pause(Math.max(60000, ms));
      continue;
    }
    if (r.status >= 500) continue;
    if (!r.ok) throw Error(f + ' ' + r.status);
    const data = html ? await r.text() : await r.json();
    fs.writeFileSync(p + '.tmp', JSON.stringify(data));
    fs.renameSync(p + '.tmp', p);
    return data;
  }
  throw Error('unavailable ' + f);
}
const app = async (id, l = 'schinese') =>
  (
    await load(
      'app-' + id + '-' + l,
      'https://store.steampowered.com/api/appdetails?appids=' + id + '&cc=cn&l=' + l,
    )
  )[id]?.data;
const get = async (f, ids, l = 'schinese', details = true) => {
  const url =
    'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
    encodeURIComponent(
      JSON.stringify({
        ids: ids.map((x) => (typeof x === 'number' ? { appid: x } : x)),
        context: { country_code: 'CN', language: l },
        data_request: {
          include_all_purchase_options: true,
          include_included_items: details,
          include_related_items: true,
          include_basic_info: true,
          include_release: true,
          include_full_description: true,
        },
      }),
    );
  return (await load(f, url)).response.store_items;
};
for (const id of ids) {
  const d = await app(id);
  const main = (await get('base-' + id, [id]))[0];
  if (!main?.visible || !d?.dlc?.length) throw Error('invalid ' + id);
  const kids = [...new Set(d.dlc)];
  const all = [];
  for (let i = 0; i < kids.length; i += 10) {
    const k = 'kids-' + id + '-' + i;
    const set = kids.slice(i, i + 10);
    const items = await get(k, set);
    if (items.length !== set.length || items.some((x, j) => x.id !== set[j])) throw Error('mismatch id ' + k);
    all.push(...items);
  }
  console.log(
    id,
    'raw',
    d.dlc.length,
    'verified',
    all.filter((x) => x.success === 1 && x.type === 4 && x.related_items?.parent_appid === id).length,
    'paid',
    all.filter((x) => x.purchase_options?.some((p) => Number(p.final_price_in_cents) > 0)).length,
    'requests',
    calls,
  );
}

// Additional evidence must be explicitly requested. Isolate monthly price captures by folder.
if (process.argv.includes('--verify')) {
  const rows = ids.flatMap((id) => [
    read('base-' + id).response.store_items[0],
    ...fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('kids-' + id + '-'))
      .flatMap((f) => read(f.slice(0, -5)).response.store_items),
  ]);
  for (const id of [4435490, 3606480, 1962663, 4384550, 3595230, 3595270])
    rows.push(...(await get('title-' + id, [id])));
  const packages = [
    ...new Set(rows.flatMap((x) => x.purchase_options?.map((o) => o.packageid) ?? []).filter(Boolean)),
  ].sort((a, b) => a - b);
  const bundles = [
    ...new Set(rows.flatMap((x) => x.purchase_options?.map((o) => o.bundleid) ?? []).filter(Boolean)),
  ];
  const apps = [...new Set(rows.map((x) => x.id))].sort((a, b) => a - b);
  console.log('product IDs', packages.length, bundles.length, apps.length);
  for (let n = 0; n < apps.length; n += 18) {
    await load(
      'ref-' + n,
      'https://store.steampowered.com/api/appdetails?appids=' +
        apps.slice(n, n + 18).join(',') +
        '&cc=cn&l=schinese&filters=price_overview',
    );
  }
  for (let n = 0; n < packages.length; n += 30) {
    await get(
      'sub-list-' + n,
      packages.slice(n, n + 30).map((packageid) => ({ packageid })),
      'schinese',
      false,
    );
  }
  console.log('cross-check calls', calls);
  for (const id of bundles) {
    try {
      await load('bundle-' + id, 'https://store.steampowered.com/bundle/' + id + '/?cc=cn&l=schinese', true);
    } catch (e) {
      if (!/ (302|301|404)$/.test(e.message)) throw e;
      console.log('redirected or unavailable', id);
    }
  }
  // The launcher's related works, unlisted items discovered in public packages,
  // and separately published rosters are independent evidence, not price overrides.
  const hubIds = [2933620, 4435490, 3606480, 1962663, 4384550, 3595230, 3595270];
  const hub = await get('hub-products', hubIds);
  for (const w of hub.filter((s) => s.type === 0)) {
    const own = (await app(w.id))?.dlc ?? [];
    if (own.length) await get('own-' + w.id, own);
  }
  for (const root of ids) {
    const listed = read('app-' + root + '-schinese')[root].data.dlc;
    const related = rows.filter((i) => i.id === root || listed.includes(i.id));
    const also = [
      ...new Set(
        related.flatMap(
          (x) =>
            x.included_items?.included_apps
              ?.filter((c) => c.type === 4 && c.related_items?.parent_appid === root && !listed.includes(c.id))
              .map((c) => c.id) ?? [],
        ),
      ),
    ].sort((a, b) => a - b);
    for (let n = 0; n < also.length; n += 10) await get('linked-' + root + '-' + n, also.slice(n, n + 10));
  }
  const linked = fs
    .readdirSync(dir)
    .filter((f) => /^linked-|^own-/.test(f))
    .flatMap((f) => read(f.slice(0, -5)).response.store_items);
  const extraIds = [...new Set(linked.map((i) => i.id))].sort((a, b) => a - b);
  const extraSubs = [
    ...new Set(linked.flatMap((x) => x.purchase_options?.map((o) => o.packageid) ?? []).filter(Boolean)),
  ].sort((a, b) => a - b);
  const extraBundles = [
    ...new Set(linked.flatMap((x) => x.purchase_options?.map((o) => o.bundleid) ?? []).filter(Boolean)),
  ];
  for (let n = 0; n < extraIds.length; n += 18)
    await load(
      'extra-ref-' + n,
      'https://store.steampowered.com/api/appdetails?appids=' +
        extraIds.slice(n, n + 18).join(',') +
        '&cc=cn&l=schinese&filters=price_overview',
    );
  for (let n = 0; n < extraSubs.length; n += 30)
    await get(
      'extra-sub-list-' + n,
      extraSubs.slice(n, n + 30).map((packageid) => ({ packageid })),
      'schinese',
      false,
    );
  for (const id of extraBundles)
    await load('bundle-' + id, 'https://store.steampowered.com/bundle/' + id + '/?cc=cn&l=schinese', true);
  const known = new Set([...packages, ...extraSubs]);
  const missing = new Set();
  for (const id of [...bundles, ...extraBundles]) {
    const raw = read('bundle-' + id).match(/data-ds-bundle-data="([^"]+)"/)?.[1];
    if (!raw) throw Error('bundle ' + id + ' has no membership evidence');
    const items = JSON.parse(raw.replaceAll('&quot;', '"')).m_rgItems;
    for (const x of items) if (!known.has(x.m_nPackageID)) missing.add(x.m_nPackageID);
  }
  if (missing.size > 30) throw Error('More than 30 new bundle packages. Check the new sample before collection.');
  if (missing.size)
    await get(
      'bundle-members',
      [...missing].map((packageid) => ({ packageid })),
      'schinese',
      false,
    );
  for (const id of [4435490, 3606480, 1962663, 4384550, 3595230, 3595270, 758420]) await app(id);
  for (const id of [381210, 4435490, 758420, 2396490]) await app(id, 'english');
  await get(
    'characters-en',
    [2922730, 2526530, 2526540, 2526550, 1622941, 1622940, 1199880, 1251000, 1763310, 2198470],
    'english',
  );
  for (const id of [
    1743482, 1641553, 1743485, 1430343, 1171657, 783409, 965388, 1100714, 71374, 977591, 1369849, 266672, 313850,
  ])
    await load(
      'package-' + id,
      'https://store.steampowered.com/api/packagedetails?packageids=' + id + '&cc=cn&l=english',
    );
  for (const id of [1369849, 1641553, 1743482, 1743485, 266672, 313850, 71374])
    await load('html-sub-' + id, 'https://store.steampowered.com/sub/' + id + '/?cc=cn&l=english', true);
  for (const id of [1938090, 4435490])
    await load('html-app-' + id, 'https://store.steampowered.com/app/' + id + '/?cc=cn&l=english', true);
  console.log('total calls', calls);
}
