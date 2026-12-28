// Local-dev-only fixed-route Steam API bridge so Windows `workerd` (which ignores HTTP_PROXY)
// can reach Steam's public Store API through Node 24's NODE_USE_ENV_PROXY during local preview.
// STRICTLY NO arbitrary URL forwarding; listens ONLY on 127.0.0.1:8789.
import http from 'node:http';

const PORT = Number(process.env.LOCAL_BRIDGE_PORT || 8789);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`Invalid LOCAL_BRIDGE_PORT: ${process.env.LOCAL_BRIDGE_PORT}`);
}
const MAX_JSON_BYTES = 1024 * 1024; // 1 MiB
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MiB
const validId = (s) => /^[1-9]\d{0,9}$/.test(String(s || ''));
const validCc = (s) => /^(cn|us|jp|hk|tw|gb|de)$/i.test(String(s || ''));

const AGE_COOKIES = 'birthtime=283993201; wants_mature_content=1; lastagecheckage=1-0-1979';

function decodeHtmlEntities(str) {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function readTextLimited(response, maxBytes) {
  const cl = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new Error(`Upstream body exceeds ${maxBytes} bytes`);
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let out = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Upstream body exceeds ${maxBytes} bytes`);
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

const BASE_GAME_REQUIREMENT_NOTICE_RE =
  /(?:此内容需要(?:在\s*Steam\s*上拥有)?[^。<\n]{0,60}?(?:基础游戏|游戏本篇|本体)[^。<\n]{0,30}?(?:才能游玩|才能畅玩|才能使用|才能够使用)|需要拥有另售的[^。<\n]{0,60}?(?:基础游戏|游戏本篇|本体)|this\s+content\s+requires\s+the\s+base\s+game|requires\s+the\s+base\s+game\s+[^.<\n]{0,60}?\s+on\s+steam\s+in\s+order\s+to\s+play|requires\s+base\s+game\s+to\s+play)/i;

function extractPrereqsFromHtml(html) {
  const bubbleMatch = html.match(/class="[^"]*game_area_dlc_bubble[^"]*"[\s\S]{0,1200}/i);
  const bubbleBaseRaw = bubbleMatch?.[0].match(/store\.steampowered\.com\/app\/(\d+)\//i)?.[1];
  const dlcBubbleBaseAppId = bubbleBaseRaw ? Number.parseInt(bubbleBaseRaw, 10) : null;
  const plain = decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  );
  const reqMatch = plain.match(BASE_GAME_REQUIREMENT_NOTICE_RE);
  const hasOwnPurchaseBox = /class="[^"]*game_area_purchase_game\b/i.test(html);
  return {
    dlcBubbleBaseAppId:
      dlcBubbleBaseAppId !== null && Number.isInteger(dlcBubbleBaseAppId) && dlcBubbleBaseAppId > 0
        ? dlcBubbleBaseAppId
        : null,
    hasBaseGameRequirementNotice: Boolean(reqMatch || dlcBubbleBaseAppId !== null),
    baseGameRequirementText: reqMatch?.[0]?.trim().slice(0, 140),
    hasOwnPurchaseBox,
  };
}

function inferHtmlCurrency(html, cc) {
  const metaCur = html.match(/itemprop="priceCurrency"\s+content="([A-Z]{3})"/i)?.[1]?.toUpperCase();
  if (metaCur && ['CNY', 'USD', 'JPY', 'HKD', 'TWD', 'GBP', 'EUR'].includes(metaCur)) {
    return metaCur;
  }
  const priceText =
    html.match(/class="discount_final_price"[^>]*>([^<]+)</)?.[1] ??
    html.match(/class="game_purchase_price price"[^>]*>([^<]+)</)?.[1] ??
    '';
  if (/HK\$/i.test(priceText)) return 'HKD';
  if (/NT\$/i.test(priceText)) return 'TWD';
  if (/£/.test(priceText)) return 'GBP';
  if (/€/.test(priceText)) return 'EUR';
  if (/\$/.test(priceText)) return 'USD';
  if (/[¥￥]/.test(priceText)) return cc === 'jp' ? 'JPY' : 'CNY';
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'method_not_allowed' }));
    }

    const u = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    let target = null;
    const cc = (u.searchParams.get('cc') || 'cn').toLowerCase();

    if (u.pathname === '/api/storeitems') {
      const ids = (u.searchParams.get('ids') || '').split(',');
      if (!ids.every(validId) || ids.length > 10 || !validCc(cc)) {
        res.writeHead(400);
        return res.end();
      }
      const params = {
        ids: ids.map((n) => ({ appid: Number(n) })),
        context: { country_code: cc.toUpperCase(), language: 'schinese' },
        data_request: {
          include_all_purchase_options: true,
          include_included_items: true,
          include_related_items: true,
          include_basic_info: true,
          include_release: true,
          include_full_description: true,
          include_assets: u.searchParams.get('art') === '1',
        },
      };
      target =
        'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
        encodeURIComponent(JSON.stringify(params));
    } else if (u.pathname === '/api/quotes') {
      const ids=JSON.parse(u.searchParams.get('ids')||'null');
      if (!Array.isArray(ids)||!ids.length||ids.length>40||!validCc(cc)||
        !ids.every(o=>o&&Object.keys(o).length===1&&['appid','packageid','bundleid'].includes(Object.keys(o)[0])&&
          Number.isInteger(Object.values(o)[0])&&validId(Object.values(o)[0]))){res.writeHead(400);return res.end();}
      const params={ids,context:{country_code:cc.toUpperCase(),language:'schinese'},data_request:{include_all_purchase_options:true}};
      target='https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json='+encodeURIComponent(JSON.stringify(params));
    } else if(u.pathname==='/api/descriptions'){
      const ids=(u.searchParams.get('ids')||'').split(',');
      if(!ids.every(validId)||ids.length>12||!validCc(cc)){res.writeHead(400);return res.end();}
      const params={ids:ids.map(s=>({appid:Number(s)})),context:{country_code:cc.toUpperCase(),language:'english'},data_request:{include_related_items:true,include_full_description:true}};
      target='https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json='+encodeURIComponent(JSON.stringify(params));
    } else if (u.pathname === '/api/suboptions') {
      const ids=(u.searchParams.get('ids')||'').split(',');
      if (!ids.every(validId)||ids.length>24||!validCc(cc)){res.writeHead(400);return res.end();}
      const params={ids:ids.map(s=>({packageid:Number(s)})),context:{country_code:cc.toUpperCase(),language:'schinese'},data_request:{include_all_purchase_options:true,include_included_items:true,include_related_items:true}};
      target='https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json='+encodeURIComponent(JSON.stringify(params));
    } else if (u.pathname === '/api/browse') {
      const appid = u.searchParams.get('appid');
      if (!validId(appid) || !validCc(cc)) {
        res.writeHead(400);
        return res.end();
      }
      const params = {ids:[{appid:Number(appid)}],context:{country_code:cc.toUpperCase(),language:'schinese'},
        data_request:{include_all_purchase_options:true,include_basic_info:true,include_related_items:true,include_release:true,include_included_items:true}};
      target = 'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json='+encodeURIComponent(JSON.stringify(params));
    } else if (u.pathname === '/api/appdetails') {
      const appids = u.searchParams.get('appids');
      if (!validId(appids) || !validCc(cc)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_params' }));
      }
      target = `https://store.steampowered.com/api/appdetails?appids=${appids}&cc=${cc}&l=${u.searchParams.get('l')==='english'?'english':'schinese'}`;
    } else if (u.pathname === '/api/packagedetails') {
      const pkgids = u.searchParams.get('packageids');
      if (!validId(pkgids) || !validCc(cc)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_params' }));
      }
      target = `https://store.steampowered.com/api/packagedetails?packageids=${pkgids}&cc=${cc}&l=schinese`;
    } else if (u.pathname === '/api/storesearch') {
      const term = (u.searchParams.get('term') || '').trim().slice(0, 100);
      if (!term || !validCc(cc)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_params' }));
      }
      target = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=schinese&cc=${cc.toUpperCase()}`;
    } else if (u.pathname === '/api/apphtml') {
      const appid = u.searchParams.get('appid');
      if (!validId(appid) || !validCc(cc)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_params' }));
      }
      const htmlRes = await fetch(`https://store.steampowered.com/app/${appid}/?cc=${cc}&l=schinese`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: {
          'User-Agent': 'TheWYJ-Steam-LocalPreview/1.3',
          Cookie: AGE_COOKIES,
        },
      });
      if (!htmlRes.ok) {
        const status = htmlRes.status >= 300 && htmlRes.status < 400 ? 502 : htmlRes.status;
        if (status===429 && htmlRes.headers.has('retry-after')) res.setHeader('Retry-After',htmlRes.headers.get('retry-after'));
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ error: 'upstream_error', status: htmlRes.status }));
      }
      const html = await readTextLimited(htmlRes, MAX_HTML_BYTES);
      const subs = [...new Set([...html.matchAll(/name="subid"\s+value="(\d+)"/g)].map((m) => Number(m[1])))];
      const bundleIds = [...new Set([...html.matchAll(/data-ds-bundleid="(\d+)"/g)].map((m) => Number(m[1])))];
      const hasDemo = /demo_above_purchase|download_demo|Free Demo/i.test(html);
      const prereqs = extractPrereqsFromHtml(html);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify({
          appid: Number(appid),
          subs,
          bundleIds: bundleIds.slice(0, 6),
          hasDemo,
          ...prereqs,
        }),
      );
    } else if (u.pathname === '/api/bundleinfo') {
      const bundleid = u.searchParams.get('bundleid');
      if (!validId(bundleid) || !validCc(cc)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_params' }));
      }
      const htmlRes = await fetch(`https://store.steampowered.com/bundle/${bundleid}/?cc=${cc}&l=schinese`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: {
          'User-Agent': 'TheWYJ-Steam-LocalPreview/1.3',
          Cookie: AGE_COOKIES,
        },
      });
      if (!htmlRes.ok) {
        const status = htmlRes.status >= 300 && htmlRes.status < 400 ? 502 : htmlRes.status;
        if (status===429 && htmlRes.headers.has('retry-after')) res.setHeader('Retry-After',htmlRes.headers.get('retry-after'));
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ error: 'upstream_error', status: htmlRes.status }));
      }
      const html = await readTextLimited(htmlRes, MAX_HTML_BYTES);
      const title = decodeHtmlEntities((html.match(/<h2 class="pageheader"[^>]*>([^<]+)<\/h2>/)?.[1] || `Bundle ${bundleid}`).trim());
      const descRaw = html.match(/class="game_area_description(?:\s+bundle_description)?"[^>]*>([\s\S]{0,1200})/)?.[1] || '';
      const description = decodeHtmlEntities(descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 500);
      const rawDataMatch = html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
      let bundleData = null;
      if (rawDataMatch) {
        try {
          bundleData = JSON.parse(decodeHtmlEntities(rawDataMatch));
        } catch {
          bundleData = null;
        }
      }
      const blockMatch = html.match(
        new RegExp(`data-ds-bundleid="${bundleid}"[\\s\\S]{0,12000}?class="game_purchase_action"[\\s\\S]{0,2500}?data-price-final="(\\d+)"`, 'i'),
      );
      const rawOfficial =
        blockMatch?.[1] ??
        html.match(/game_purchase_discount[^>]*data-price-final="(\d+)"/i)?.[1] ??
        html.match(/game_purchase_price[^>]*data-price-final="(\d+)"/i)?.[1];
      const officialPriceMinor = rawOfficial ? Number.parseInt(rawOfficial, 10) : null;
      const officialCurrency = inferHtmlCurrency(html, cc);
      const freeItemAppIds = (() => {
        // NEW-07 fix: Strict per-item DOM slicing (attribute-order agnostic, tag-depth bounded,
        // and stops at game_area_purchase_game / sibling container boundaries).
        if (!html || typeof html !== 'string') return [];
        const freeIds = new Set();
        const ITEM_CLASS_RE = /\bclass\s*=\s*(?:"[^"]*\b(?:tab_item|bundle_package_item)\b[^"]*"|'[^']*\b(?:tab_item|bundle_package_item)\b[^']*')/i;
        const APP_ID_ATTR_RE = /\bdata-ds-appid\s*=\s*(?:"(\d+(?:,\d+)*)"|'(\d+(?:,\d+)*)')/i;
        const STOP_BOUNDARY_RE =
          /(?:<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\b(?:game_area_purchase_game|game_area_purchase_game_wrapper|game_purchase_action|bundle_package_item|tab_item|page_content_ctn|bundle_base_languages|bundle_footer)\b[^"]*"|'[^']*\b(?:game_area_purchase_game|game_area_purchase_game_wrapper|game_purchase_action|bundle_package_item|tab_item|page_content_ctn|bundle_base_languages|bundle_footer)\b[^']*')|<\/(?:section|tr|li|article)\b)/i;
        const FREE_PRICE_RE = /^(?:免费|免费开玩|free|free\s*to\s*play)$/i;

        const parseAppIds = (raw) =>
          raw
            .split(',')
            .map((s) => Number.parseInt(s.trim(), 10))
            .filter((n) => Number.isInteger(n) && n > 0);

        const extractOwnInnerSlice = (tagName, openTagEnd, nextLimit) => {
          const hardEnd = Math.min(html.length, nextLimit, openTagEnd + 4000);
          let end = hardEnd;
          if (tagName === 'div' || tagName === 'tr' || tagName === 'li' || tagName === 'article') {
            const tagRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
            tagRe.lastIndex = openTagEnd;
            let depth = 1;
            let tm;
            while ((tm = tagRe.exec(html)) !== null) {
              if (tm.index >= hardEnd) break;
              const tok = tm[0];
              if (tok.startsWith('</')) {
                depth--;
                if (depth === 0) {
                  end = tm.index;
                  break;
                }
              } else if (!tok.endsWith('/>')) {
                depth++;
              }
            }
          }
          let slice = html.slice(openTagEnd, end);
          const stopIdx = slice.search(STOP_BOUNDARY_RE);
          if (stopIdx >= 0) slice = slice.slice(0, stopIdx);
          return slice;
        };

        const hasFreePrice = (slice) => {
          const pm =
            slice.match(/class\s*=\s*(?:"[^"]*\bdiscount_final_price\b[^"]*"|'[^']*\bdiscount_final_price\b[^']*')[^>]*>([^<]+)</i) ??
            slice.match(/class\s*=\s*(?:"[^"]*\bgame_purchase_price\b[^"]*"|'[^']*\bgame_purchase_price\b[^']*')[^>]*>([^<]+)</i);
          return Boolean(pm && FREE_PRICE_RE.test(pm[1].trim()));
        };

        const markers = [];
        for (const m of html.matchAll(/<div\b([^>]*)>/gi)) {
          const start = m.index ?? -1;
          if (start < 0) continue;
          const attrs = m[1];
          if (!ITEM_CLASS_RE.test(attrs)) continue;
          const appMatch = attrs.match(APP_ID_ATTR_RE);
          if (!appMatch) continue;
          const ids = parseAppIds(appMatch[1] ?? appMatch[2] ?? '');
          if (ids.length > 0) markers.push({ start, openTagEnd: start + m[0].length, appIds: ids });
        }

        if (markers.length > 0) {
          for (let i = 0; i < markers.length; i++) {
            const cur = markers[i];
            const nextStart = i + 1 < markers.length ? markers[i + 1].start : html.length;
            const slice = extractOwnInnerSlice('div', cur.openTagEnd, nextStart);
            if (hasFreePrice(slice)) {
              for (const id of cur.appIds) freeIds.add(id);
            }
          }
        } else {
          const attrs = [];
          for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
            const start = m.index ?? -1;
            if (start < 0) continue;
            const appMatch = m[2].match(APP_ID_ATTR_RE);
            if (!appMatch) continue;
            const ids = parseAppIds(appMatch[1] ?? appMatch[2] ?? '');
            if (ids.length > 0) {
              attrs.push({
                tagName: m[1].toLowerCase(),
                start,
                openTagEnd: start + m[0].length,
                appIds: ids,
              });
            }
          }
          for (let i = 0; i < attrs.length; i++) {
            const cur = attrs[i];
            const nextStart = i + 1 < attrs.length ? attrs[i + 1].start : html.length;
            const slice = extractOwnInnerSlice(cur.tagName, cur.openTagEnd, Math.min(nextStart, cur.openTagEnd + 1500));
            if (hasFreePrice(slice)) {
              for (const id of cur.appIds) freeIds.add(id);
            }
          }
        }
        return [...freeIds];
      })();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify({
          id: Number(bundleid),
          title,
          description,
          bundleData,
          officialPriceMinor: officialPriceMinor !== null && Number.isSafeInteger(officialPriceMinor) && officialPriceMinor > 0 ? officialPriceMinor : null,
          officialCurrency,
          freeItemAppIds,
        }),
      );
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'not_found' }));
    }

    const upstream = await fetch(target, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'TheWYJ-Steam-LocalPreview/1.3' },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'upstream_redirect_blocked', status: upstream.status }));
    }
    const body = await readTextLimited(upstream, u.pathname==='/api/storeitems'?MAX_JSON_BYTES*5:MAX_JSON_BYTES);
    if(upstream.status===429&&upstream.headers.has('retry-after'))res.setHeader('Retry-After',upstream.headers.get('retry-after'));
    res.writeHead(upstream.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bridge_error', message: String(err?.message || err).slice(0, 200) }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[local-steam-bridge] Listening on http://127.0.0.1:${PORT} (V1.3 fixed Steam routes)`);
});
