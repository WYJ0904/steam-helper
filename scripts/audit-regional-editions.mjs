// Bounded collection of region-specific license evidence, never account data.
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { evidenceDir } from './large-store-cases.mjs';
const markets = { CN: 'cn', US: 'us', JP: 'jp', HK: 'hk', TW: 'tw', GB: 'gb', EU: 'de' };
let count = 0;
async function capture(key, url) {
  const target = evidenceDir + '/market-' + key + '.json';
  if (fs.existsSync(target)) return JSON.parse(fs.readFileSync(target, 'utf8'));
  if (!process.argv.includes('--fetch')) throw Error('Explicit --fetch required for ' + key);
  for (let t = 0; t < 2; t++) {
    if (++count > 32) throw Error('stop at request budget');
    await delay(2100 * (1 + t));
    const r = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'manual' });
    if (r.status === 429)
      throw Error('Steam rate limit. Resume after ' + (r.headers.get('retry-after') ?? 'the upstream cooldown'));
    if (r.status >= 500) continue;
    if (!r.ok) throw Error(key + ' status ' + r.status);
    const v = await r.json();
    fs.writeFileSync(target + '.tmp', JSON.stringify(v));
    fs.renameSync(target + '.tmp', target);
    return v;
  }
  throw Error('upstream not available ' + key);
}
for (const [market, cc] of Object.entries(markets)) {
  const ids = [4435490, 381210];
  for (const appid of ids) {
    const j = await capture(
      market + '-' + appid,
      'https://store.steampowered.com/api/appdetails?appids=' + appid + '&cc=' + cc + '&l=schinese',
    );
    const a = j[appid].data;
    console.log(
      market,
      appid,
      a?.price_overview?.currency,
      a?.package_groups?.[0]?.subs
        ?.map((s) => [s.packageid, s.price_in_cents_with_discount])
        .map((p) => p.join('/'))
        .join(' '),
    );
  }
  const packs = await capture(
    market + '-packs',
    'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
      encodeURIComponent(
        JSON.stringify({
          ids: [2526530, 2526540, 2526550].map((appid) => ({ appid })),
          context: { country_code: cc.toUpperCase(), language: 'schinese' },
          data_request: {
            include_all_purchase_options: true,
            include_included_items: true,
            include_related_items: true,
          },
        }),
      ),
  );
  if (packs.response.store_items.length !== 3) throw Error('incomplete ' + market);
  const data = await capture(
    market + '-products',
    'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
      encodeURIComponent(
        JSON.stringify({
          ids: ids.map((appid) => ({ appid })),
          context: { country_code: cc.toUpperCase(), language: 'schinese' },
          data_request: {
            include_all_purchase_options: true,
            include_included_items: true,
            include_basic_info: true,
            include_related_items: true,
            include_release: true,
            include_full_description: true,
          },
        }),
      ),
  );
  for (const item of data.response.store_items)
    console.log(
      '  ',
      market,
      item.id,
      item.success,
      item.purchase_options
        ?.filter((o) => o.packageid && o.package_group === 'default')
        .map((o) => o.packageid + '/' + o.formatted_final_price)
        .join(', '),
    );
}
console.log('New requests', count);
