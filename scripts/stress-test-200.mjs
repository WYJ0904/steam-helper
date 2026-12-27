#!/usr/bin/env node
// Polite, cached, rate-limited 200+ real-game generic parser & solver stress test.
// Reads AppIDs from the local 211,123-game D1 SQLite catalog, caches Steam API snapshots
// under scripts/snapshots/stress200/ (gitignored), and replays them through dist-qa/.
// Never scrapes HTML aggressively, respects 429/Retry-After, uses >=350ms spacing.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildDynamicGameRecord,
  classifyEditionTier,
  classifyDlcCategory,
  extractStoreHtmlPrerequisites,
} from '../dist-qa/lib/steamParser.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

const ROOT = process.cwd();
const CACHE_DIR = path.join(ROOT, 'scripts', 'snapshots', 'stress200');
const ARGS = new Set(process.argv.slice(2));
const DRY_LIST = ARGS.has('--list');
const REPLAY_ONLY = ARGS.has('--replay');
const SKIP_DLC = ARGS.has('--skip-dlc');
const LIMIT = (() => {
  const arg = process.argv.find((a) => a.startsWith('--limit='));
  return arg ? Math.max(1, Number.parseInt(arg.split('=')[1], 10)) : 220;
})();
const MAX_FETCH = (() => {
  const arg = process.argv.find((a) => a.startsWith('--max-fetch='));
  return arg ? Math.max(0, Number.parseInt(arg.split('=')[1], 10)) : 220;
})();
const DELAY_MS = (() => {
  const arg = process.argv.find((a) => a.startsWith('--delay-ms='));
  return arg ? Math.max(250, Number.parseInt(arg.split('=')[1], 10)) : 350;
})();
const OFFSET = (() => {
  const arg = process.argv.find((a) => a.startsWith('--offset='));
  return arg ? Math.max(0, Number.parseInt(arg.split('=')[1], 10)) : 0;
})();

const PUBLISHER_PATTERNS = [
  // Ubisoft
  { group: 'Ubisoft', like: "assassin's creed%" },
  { group: 'Ubisoft', like: 'far cry%' },
  { group: 'Ubisoft', like: "tom clancy's%" },
  { group: 'Ubisoft', like: 'watch_dogs%' },
  { group: 'Ubisoft', like: 'watch dogs%' },
  { group: 'Ubisoft', like: 'anno 1800%' },
  { group: 'Ubisoft', like: 'anno 2205%' },
  { group: 'Ubisoft', like: 'for honor%' },
  { group: 'Ubisoft', like: 'the crew%' },
  { group: 'Ubisoft', like: 'steep%' },
  { group: 'Ubisoft', like: 'immortals fenyx%' },
  { group: 'Ubisoft', like: 'south park%' },
  { group: 'Ubisoft', like: 'prince of persia%' },
  // EA
  { group: 'EA', like: 'mass effect%' },
  { group: 'EA', like: 'dragon age%' },
  { group: 'EA', like: 'battlefield%' },
  { group: 'EA', like: 'need for speed%' },
  { group: 'EA', like: 'dead space%' },
  { group: 'EA', like: 'the sims 4%' },
  { group: 'EA', like: 'titanfall%' },
  { group: 'EA', like: 'star wars jedi%' },
  { group: 'EA', like: 'star wars battlefront%' },
  { group: 'EA', like: 'crysis%' },
  { group: 'EA', like: "mirror's edge%" },
  { group: 'EA', like: 'burnout paradise%' },
  { group: 'EA', like: 'it takes two%' },
  // Capcom
  { group: 'Capcom', like: 'resident evil%' },
  { group: 'Capcom', like: 'monster hunter%' },
  { group: 'Capcom', like: 'street fighter%' },
  { group: 'Capcom', like: 'devil may cry%' },
  { group: 'Capcom', like: 'dead rising%' },
  { group: 'Capcom', like: "dragon's dogma%" },
  { group: 'Capcom', like: 'mega man%' },
  { group: 'Capcom', like: 'phoenix wright%' },
  { group: 'Capcom', like: 'ace attorney%' },
  { group: 'Capcom', like: 'onimusha%' },
  // 2K
  { group: '2K', like: 'borderlands%' },
  { group: '2K', like: "sid meier's civilization%" },
  { group: '2K', like: 'bioshock%' },
  { group: '2K', like: 'xcom%' },
  { group: '2K', like: 'mafia%' },
  { group: '2K', like: 'nba 2k%' },
  { group: '2K', like: 'wwe 2k%' },
  { group: '2K', like: "tiny tina's%" },
  { group: '2K', like: "marvel's midnight suns%" },
  { group: '2K', like: 'the quarry%' },
  // Bethesda
  { group: 'Bethesda', like: 'fallout%' },
  { group: 'Bethesda', like: 'the elder scrolls%' },
  { group: 'Bethesda', like: 'doom%' },
  { group: 'Bethesda', like: 'dishonored%' },
  { group: 'Bethesda', like: 'wolfenstein%' },
  { group: 'Bethesda', like: 'starfield%' },
  { group: 'Bethesda', like: 'prey%' },
  { group: 'Bethesda', like: 'the evil within%' },
  { group: 'Bethesda', like: 'deathloop%' },
  { group: 'Bethesda', like: 'quake%' },
  { group: 'Bethesda', like: 'ghostwire: tokyo%' },
  { group: 'Bethesda', like: 'rage 2%' },
  // Other major complex DLC / edition publishers
  { group: 'Paradox', like: 'cities: skylines%' },
  { group: 'Paradox', like: 'europa universalis%' },
  { group: 'Paradox', like: 'hearts of iron%' },
  { group: 'Paradox', like: 'stellaris%' },
  { group: 'Paradox', like: 'crusader kings%' },
  { group: 'Other', like: 'the witcher%' },
  { group: 'Other', like: 'cyberpunk 2077%' },
  { group: 'Other', like: 'hitman%' },
  { group: 'Other', like: 'total war:%' },
  { group: 'Other', like: 'dark souls%' },
  { group: 'Other', like: 'elden ring%' },
  { group: 'Other', like: 'tomb raider%' },
  { group: 'Other', like: 'metro exodus%' },
  { group: 'Other', like: 'dying light%' },
  { group: 'Other', like: 'tekken%' },
  { group: 'Other', like: 'payday%' },
  { group: 'Other', like: 'mortal kombat%' },
  { group: 'Other', like: 'batman: arkham%' },
  { group: 'Other', like: 'middle-earth:%' },
  { group: 'Other', like: 'control ultimate%' },
  { group: 'Other', like: 'yakuza%' },
  { group: 'Other', like: 'persona %' },
  { group: 'Other', like: 'nioh%' },
  { group: 'Other', like: 'final fantasy%' },
  { group: 'Other', like: 'kingdom hearts%' },
  { group: 'Other', like: 'deus ex:%' },
  { group: 'Other', like: 'just cause%' },
  { group: 'Other', like: 'saints row%' },
  { group: 'Other', like: 'far: %' },
];

const EXCLUDE_TITLE_RE =
  /(soundtrack|artbook|art book|ost\b|trailer|teaser|dedicated server|sdk\b|benchmark|beta\b|playtest|demo\b|wallpaper|pack\b|skin\b|costume|outfit|theme\b|coloring|manual|bonus content|pre-order|upgrade\b|season pass|expansion pass|character pass|dlc\b|kit\b|bundle\b|addon|add-on|comic|novel|guide\b|editor|tool\b|voucher|coins?\b|points?\b|currency|trial\b|sample)/i;

function findLocalD1File() {
  const dir = path.join(ROOT, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  if (files.length === 0) throw new Error('No local D1 SQLite database found');
  return path.join(dir, files[0]);
}

function selectTargetApps() {
  const dbPath = findLocalD1File();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const version = db.prepare('SELECT value FROM catalog_meta WHERE key = ?').get('active_version')?.value;
  if (!version) throw new Error('No active_version in catalog_meta');

  const picked = new Map();
  const perGroup = { Ubisoft: 0, EA: 0, Capcom: 0, '2K': 0, Bethesda: 0, Paradox: 0, Other: 0 };
  const groupCap = { Ubisoft: 40, EA: 36, Capcom: 36, '2K': 32, Bethesda: 32, Paradox: 18, Other: 46 };

  for (const pat of PUBLISHER_PATTERNS) {
    const rows = db
      .prepare(
        `SELECT appid, name, app_type FROM catalog_apps
         WHERE version = ? AND app_type = 'game' AND name_norm LIKE ?
         ORDER BY LENGTH(name) ASC, appid ASC
         LIMIT 40`,
      )
      .all(version, pat.like);

    for (const r of rows) {
      if (picked.size >= LIMIT) break;
      if (perGroup[pat.group] >= groupCap[pat.group]) continue;
      if (picked.has(r.appid)) continue;
      if (EXCLUDE_TITLE_RE.test(r.name)) continue;
      if (r.name.length > 52) continue;
      picked.set(r.appid, { appId: r.appid, name: r.name, group: pat.group });
      perGroup[pat.group]++;
    }
  }

  db.close();
  return { apps: [...picked.values()], perGroup };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function politeFetchJson(url) {
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'TheWYJ-Steam-Audit/1.3 (low-rate cached stress test)' },
  });
  if (res.status === 429) {
    const retryAfter = Number.parseInt(res.headers.get('retry-after') || '10', 10);
    throw Object.assign(new Error('HTTP 429 rate limited'), { status: 429, retryAfter: Number.isFinite(retryAfter) ? retryAfter : 10 });
  }
  if (!res.ok) return { ok: false, status: res.status, json: null };
  return { ok: true, status: res.status, json: await res.json() };
}

const AGE_COOKIES = 'birthtime=283993201; wants_mature_content=1; lastagecheckage=1-0-1979';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function politeFetchHtml(url) {
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    headers: {
      'User-Agent': 'TheWYJ-Steam-Audit/1.3 (low-rate cached stress test)',
      Cookie: AGE_COOKIES,
    },
  });
  if (res.status === 429) {
    const retryAfter = Number.parseInt(res.headers.get('retry-after') || '10', 10);
    throw Object.assign(new Error('HTTP 429 rate limited'), { status: 429, retryAfter: Number.isFinite(retryAfter) ? retryAfter : 10 });
  }
  if (!res.ok) return { ok: false, status: res.status, html: '' };
  return { ok: true, status: res.status, html: await res.text() };
}

async function fetchStoreBundleSnapshot(bundleId) {
  const res = await politeFetchHtml(`https://store.steampowered.com/bundle/${bundleId}/?cc=cn&l=schinese`);
  await sleep(DELAY_MS);
  if (!res.ok || !res.html) return null;
  const html = res.html;
  const title = decodeHtmlEntities((html.match(/<h2 class="pageheader"[^>]*>([^<]+)<\/h2>/)?.[1] || `Bundle ${bundleId}`).trim());
  const descRaw = html.match(/class="game_area_description(?:\s+bundle_description)?"[^>]*>([\s\S]{0,1200})/)?.[1] || '';
  const description = decodeHtmlEntities(descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 500);
  const rawDataMatch = html.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
  if (!rawDataMatch) return null;
  let bundleData = null;
  try {
    bundleData = JSON.parse(decodeHtmlEntities(rawDataMatch));
  } catch {
    return null;
  }
  const blockMatch = html.match(
    new RegExp(`data-ds-bundleid="${bundleId}"[\\s\\S]{0,12000}?class="game_purchase_action"[\\s\\S]{0,2500}?data-price-final="(\\d+)"`, 'i'),
  );
  const rawOfficial =
    blockMatch?.[1] ??
    html.match(/game_purchase_discount[^>]*data-price-final="(\d+)"/i)?.[1] ??
    html.match(/game_purchase_price[^>]*data-price-final="(\d+)"/i)?.[1];
  const officialPriceMinor = rawOfficial ? Number.parseInt(rawOfficial, 10) : null;
  const metaCur = html.match(/itemprop="priceCurrency"\s+content="([A-Z]{3})"/i)?.[1]?.toUpperCase();
  const officialCurrency = metaCur && ['CNY', 'USD', 'JPY', 'HKD', 'TWD', 'GBP', 'EUR'].includes(metaCur) ? metaCur : 'CNY';
  const freeItemAppIds = (() => {
    // NEW-07 fix: Strict per-item DOM slicing (never cross adjacent item nodes)
    const freeIds = new Set();
    const markerRe = /<div\b[^>]*\bclass="[^"]*(?:tab_item|bundle_package_item)[^"]*"[^>]*\bdata-ds-appid="(\d+(?:,\d+)*)"/gi;
    const markers = [];
    for (const m of html.matchAll(markerRe)) {
      const start = m.index ?? -1;
      if (start < 0) continue;
      const ids = m[1].split(',').map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length > 0) markers.push({ start, appIds: ids });
    }
    if (markers.length > 0) {
      for (let i = 0; i < markers.length; i++) {
        const cur = markers[i];
        const nextStart = i + 1 < markers.length ? markers[i + 1].start : Math.min(html.length, cur.start + 4000);
        let slice = html.slice(cur.start, Math.min(nextStart, cur.start + 4000));
        const subStop = slice.search(/(?:<div\b[^>]*\bclass="[^"]*(?:bundle_package_item|game_purchase_action|page_content_ctn|bundle_base_languages|bundle_footer)[^"]*"|<\/section\b)/i);
        if (subStop > 0) slice = slice.slice(0, subStop);
        const pm = slice.match(/class="[^"]*\bdiscount_final_price\b[^"]*"[^>]*>([^<]+)</i) ?? slice.match(/class="[^"]*\bgame_purchase_price\b[^"]*"[^>]*>([^<]+)</i);
        if (pm && /^(?:免费|免费开玩|free|free\s*to\s*play)$/i.test(pm[1].trim())) {
          for (const id of cur.appIds) freeIds.add(id);
        }
      }
    } else {
      const attrs = [];
      for (const m of html.matchAll(/data-ds-appid="(\d+(?:,\d+)*)"/gi)) {
        const start = m.index ?? -1;
        if (start < 0) continue;
        const ids = m[1].split(',').map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
        if (ids.length > 0) attrs.push({ start, appIds: ids });
      }
      for (let i = 0; i < attrs.length; i++) {
        const cur = attrs[i];
        const nextStart = i + 1 < attrs.length ? attrs[i + 1].start : Math.min(html.length, cur.start + 1500);
        let slice = html.slice(cur.start, Math.min(nextStart, cur.start + 1500));
        const boundary = slice.search(/(?:class="[^"]*\b(?:game_purchase_action|bundle_footer|bundle_package_item|tab_item)\b|<\/(?:tr|li|article)\b)/i);
        if (boundary > 0) slice = slice.slice(0, boundary);
        const pm = slice.match(/class="[^"]*\bdiscount_final_price\b[^"]*"[^>]*>([^<]+)</i) ?? slice.match(/class="[^"]*\bgame_purchase_price\b[^"]*"[^>]*>([^<]+)</i);
        if (pm && /^(?:免费|免费开玩|free|free\s*to\s*play)$/i.test(pm[1].trim())) {
          for (const id of cur.appIds) freeIds.add(id);
        }
      }
    }
    return [...freeIds];
  })();
  return {
    id: bundleId,
    title,
    description,
    bundleData,
    officialPriceMinor: officialPriceMinor !== null && Number.isSafeInteger(officialPriceMinor) && officialPriceMinor > 0 ? officialPriceMinor : null,
    officialCurrency,
    freeItemAppIds,
  };
}

async function fetchAndCacheGame(target) {
  const cachePath = path.join(CACHE_DIR, `${target.appId}.json`);
  if (fs.existsSync(cachePath)) {
    return { status: 'cached', data: JSON.parse(await fsp.readFile(cachePath, 'utf8')) };
  }
  if (REPLAY_ONLY) {
    return { status: 'missing', data: null };
  }

  const appRes = await politeFetchJson(
    `https://store.steampowered.com/api/appdetails?appids=${target.appId}&cc=cn&l=schinese`,
  );
  await sleep(DELAY_MS);

  const rec = appRes.json?.[String(target.appId)];
  const d = rec?.success ? rec.data : null;
  if (!d || d.steam_appid !== target.appId || d.type !== 'game') {
    const empty = {
      appId: target.appId,
      group: target.group,
      name: target.name,
      region: 'CN',
      capturedAt: new Date().toISOString(),
      fetchStatus: appRes.ok ? (d?.type ? `non_game:${d.type}` : 'unavailable') : `http_${appRes.status}`,
      packages: [],
      bundles: [],
      allDlcIds: [],
      loadedDlcs: [],
    };
    await fsp.writeFile(cachePath, JSON.stringify(empty, null, 2));
    return { status: 'fetched_empty', data: empty };
  }

  // BUG-11 fix: Also inspect store page HTML to capture real subIds, bundleIds, and bundle pricing!
  const appHtmlRes = await politeFetchHtml(`https://store.steampowered.com/app/${target.appId}/?cc=cn&l=schinese`);
  await sleep(DELAY_MS);
  const htmlSubs = appHtmlRes.ok
    ? [...new Set([...appHtmlRes.html.matchAll(/name="subid"\s+value="(\d+)"/g)].map((m) => Number(m[1])))]
    : [];
  const htmlBundleIds = appHtmlRes.ok
    ? [...new Set([...appHtmlRes.html.matchAll(/data-ds-bundleid="(\d+)"/g)].map((m) => Number(m[1])))].slice(0, 4)
    : [];

  const apiPkgIds = Array.isArray(d.packages) ? d.packages.filter((n) => Number.isInteger(n) && n > 0) : [];
  const pkgIds = [...new Set([...apiPkgIds, ...htmlSubs])].slice(0, 8);
  const packages = [];
  for (const subId of pkgIds) {
    const pkgRes = await politeFetchJson(
      `https://store.steampowered.com/api/packagedetails?packageids=${subId}&cc=cn&l=schinese`,
    );
    await sleep(DELAY_MS);
    const pr = pkgRes.json?.[String(subId)];
    if (pr?.success && pr.data) {
      const pd = pr.data;
      const p = pd.price;
      packages.push({
        id: subId,
        name: typeof pd.name === 'string' && pd.name.trim() ? pd.name.trim() : `程序包 ${subId}`,
        currency: typeof p?.currency === 'string' ? p.currency : null,
        priceMinor: typeof p?.final === 'number' && Number.isSafeInteger(p.final) && p.final >= 0 ? p.final : null,
        initialPriceMinor: typeof p?.initial === 'number' && Number.isSafeInteger(p.initial) && p.initial >= 0 ? p.initial : null,
        discountPercent: typeof p?.discount_percent === 'number' ? p.discount_percent : 0,
        apps: Array.isArray(pd.apps)
          ? pd.apps
              .filter((a) => Number.isInteger(a?.id) && a.id > 0)
              .map((a) => ({ id: a.id, name: typeof a.name === 'string' ? a.name.trim() : `App ${a.id}` }))
          : [],
        capturedAt: new Date().toISOString(),
      });
    }
  }

  const allDlcIds = Array.isArray(d.dlc) ? [...new Set(d.dlc.filter((n) => Number.isInteger(n) && n > 0))] : [];
  const loadedDlcs = [];
  // Fetch up to 2 sample DLCs per game unless --skip-dlc is passed (to stay well inside Steam rate limits)
  if (!SKIP_DLC) for (const dlcId of allDlcIds.slice(0, 2)) {
    const dRes = await politeFetchJson(
      `https://store.steampowered.com/api/appdetails?appids=${dlcId}&cc=cn&l=schinese`,
    );
    await sleep(DELAY_MS);
    const dr = dRes.json?.[String(dlcId)];
    const dd = dr?.success ? dr.data : null;
    if (dd && dd.steam_appid === dlcId && typeof dd.name === 'string') {
      const po = dd.price_overview;
      const fg = dd.fullgame?.appid;
      const parentId = typeof fg === 'number' ? fg : typeof fg === 'string' && /^\d+$/.test(fg) ? Number(fg) : null;
      let prereqFields = {};
      if (typeof dd.type === 'string' && dd.type.toLowerCase() === 'game' && parentId === null) {
        const dlcHtml = await politeFetchHtml(`https://store.steampowered.com/app/${dlcId}/?cc=cn&l=schinese`);
        await sleep(DELAY_MS);
        if (dlcHtml.ok) {
          const p = extractStoreHtmlPrerequisites(dlcHtml.html);
          prereqFields = {
            htmlPrerequisiteChecked: true,
            dlcBubbleBaseAppId: p.dlcBubbleBaseAppId,
            hasBaseGameRequirementNotice: p.hasBaseGameRequirementNotice,
            baseGameRequirementText: p.baseGameRequirementText,
            standalonePurchaseVerified: !p.dlcBubbleBaseAppId && !p.hasBaseGameRequirementNotice && p.hasOwnPurchaseBox,
          };
        }
      }
      loadedDlcs.push({
        appid: dlcId,
        name: dd.name.trim(),
        shortDescription: typeof dd.short_description === 'string' ? dd.short_description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 280) : undefined,
        appType: typeof dd.type === 'string' ? dd.type.toLowerCase() : undefined,
        fullgameAppId: parentId,
        ...prereqFields,
        isFree: dd.is_free === true,
        currency: po?.currency === 'CNY' ? 'CNY' : null,
        priceMinor: po?.currency === 'CNY' && Number.isSafeInteger(po.final) && po.final > 0 ? po.final : null,
        initialPriceMinor: po?.currency === 'CNY' && Number.isSafeInteger(po.initial) ? po.initial : null,
        discountPercent: typeof po?.discount_percent === 'number' ? po.discount_percent : 0,
        packages: Array.isArray(dd.packages) ? dd.packages.filter((n) => Number.isInteger(n) && n > 0) : [],
        capturedAt: new Date().toISOString(),
      });
    }
  }

  const bundles = [];
  for (const bId of htmlBundleIds) {
    const bSnap = await fetchStoreBundleSnapshot(bId);
    if (bSnap) bundles.push(bSnap);
  }

  const snap = {
    appId: target.appId,
    group: target.group,
    name: typeof d.name === 'string' ? d.name.trim() : target.name,
    publisher: Array.isArray(d.publishers) ? d.publishers[0] : undefined,
    developer: Array.isArray(d.developers) ? d.developers[0] : undefined,
    region: 'CN',
    isFreeApp: d.is_free === true,
    hasDemo: (Array.isArray(d.demos) && d.demos.length > 0) || (appHtmlRes.ok && /demo_above_purchase|download_demo|Free Demo/i.test(appHtmlRes.html)),
    capturedAt: new Date().toISOString(),
    fetchStatus: 'ok',
    packages,
    bundles,
    allDlcIds,
    loadedDlcs,
  };
  await fsp.writeFile(cachePath, JSON.stringify(snap, null, 2));
  return { status: 'fetched_ok', data: snap };
}

function auditSnapshot(snap) {
  const result = {
    appId: snap.appId,
    group: snap.group || 'Other',
    name: snap.name,
    fetchStatus: snap.fetchStatus || 'ok',
    tiers: {},
    offerKinds: {},
    dlcCategories: {},
    flags: [],
    errors: [],
    dataTrust: null,
    offerCount: 0,
    dlcCount: snap.allDlcIds?.length ?? 0,
    packageCount: snap.packages?.length ?? 0,
  };

  if (snap.fetchStatus && snap.fetchStatus !== 'ok') return result;

  try {
    const game = buildDynamicGameRecord({
      appId: snap.appId,
      name: snap.name,
      region: 'CN',
      headerImage: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${snap.appId}/header.jpg`,
      developers: snap.developer ? [snap.developer] : [],
      publishers: snap.publisher ? [snap.publisher] : [],
      isFreeApp: Boolean(snap.isFreeApp),
      hasDemo: Boolean(snap.hasDemo),
      packages: snap.packages || [],
      bundles: snap.bundles || [],
      allDlcIds: snap.allDlcIds || [],
      loadedDlcs: snap.loadedDlcs || [],
      nowIso: snap.capturedAt || new Date().toISOString(),
    });

    result.dataTrust = game.dataTrust;
    result.offerCount = game.offers.length;

    for (const o of game.offers) {
      const t = o.editionTier || 'undefined';
      result.tiers[t] = (result.tiers[t] || 0) + 1;
      result.offerKinds[o.offerKind] = (result.offerKinds[o.offerKind] || 0) + 1;
      if (o.contentsIncomplete) result.flags.push('incomplete_offer');
      if (o.editionTier === 'upgrade') result.flags.push('has_upgrade');
      if (o.editionTier === 'partial') result.flags.push('has_partial');
      if (o.editionTier === 'collection') result.flags.push('has_collection');
      if (o.editionTier === 'expansion') result.flags.push('has_standalone_expansion');
      const p = o.prices.CN;
      if (p) {
        if (p.currency !== 'CNY') result.errors.push(`wrong_currency:${o.id}:${p.currency}`);
        if (p.priceMinor !== null && (!Number.isSafeInteger(p.priceMinor) || p.priceMinor < 0)) {
          result.errors.push(`bad_price:${o.id}:${p.priceMinor}`);
        }
        if (o.offerKind === 'complete' && p.priceMinor !== null && !p.isEstimated) {
          result.errors.push(`cts_missing_estimated:${o.id}`);
        }
      }
      if (
        o.entityKind === 'bundle' &&
        !o.grants.some((g) => g.entitlementId === game.baseEntitlementId) &&
        o.grants.some((g) => game.entitlements.find((e) => e.id === g.entitlementId && e.parentAppId === game.appId && e.playability !== 'standalone')) &&
        !o.requires.includes(game.baseEntitlementId)
      ) {
        result.errors.push(`dlc_only_bundle_missing_requires:${o.id}`);
      }
    }

    for (const b of snap.bundles || []) {
      const bo = game.offers.find((o) => o.id === `bundle/${b.id}`);
      if (bo && typeof b.officialPriceMinor === 'number' && b.officialPriceMinor > 0 && bo.prices.CN?.priceMinor !== b.officialPriceMinor) {
        const items = b.bundleData?.m_rgItems || [];
        const hasMissingApp = items.some((it) => !Array.isArray(it.m_rgIncludedAppIDs) || it.m_rgIncludedAppIDs.length === 0);
        if (!hasMissingApp) {
          result.errors.push(`bundle_official_price_mismatch:bundle/${b.id}:expected=${b.officialPriceMinor}:actual=${bo.prices.CN?.priceMinor}`);
        }
      }
    }

    for (const e of game.entitlements) {
      if (e.isCrossGame) continue;
      result.dlcCategories[e.category] = (result.dlcCategories[e.category] || 0) + 1;
      if (e.category === 'season_pass') result.flags.push('has_season_pass');
      if (e.isFree && e.id !== game.baseEntitlementId) result.flags.push('has_free_dlc');
      if (e.evidence.sourceLabel.includes('归属冲突')) result.flags.push('dlc_conflict');
    }
    if (game.hasDemo) result.flags.push('has_demo');

    // Run solver invariants across unowned & owned-base × story/playable
    const nowMs = Date.parse(snap.capturedAt || new Date().toISOString()) + 1000;
    for (const owned of [[], [game.baseEntitlementId]]) {
      for (const goal of ['story', 'playable']) {
        const targets = getGoalTargetIds(game, goal, []);
        const rec = buildRecommendation(game, 'CN', owned, targets, {}, nowMs);
        if (rec.primary) {
          if (!Number.isSafeInteger(rec.primary.totalMinor) || rec.primary.totalMinor < 0) {
            result.errors.push(`bad_total:${goal}:${rec.primary.totalMinor}`);
          }
          if (game.dataTrust === 'partial' && rec.primary.isOptimalLabel.includes('已核实方案中最低')) {
            result.errors.push(`false_optimal_label_on_partial:${goal}`);
          }
        }
      }
    }
  } catch (err) {
    result.errors.push(`exception:${err.message}`);
  }

  result.flags = [...new Set(result.flags)];
  return result;
}

async function main() {
  const { apps, perGroup } = selectTargetApps();
  console.log(JSON.stringify({ selectedCount: apps.length, perGroup }, null, 2));
  if (DRY_LIST) {
    for (const a of apps.slice(0, 30)) console.log(`  [${a.group}] ${a.appId} ${a.name}`);
    return;
  }

  await fsp.mkdir(CACHE_DIR, { recursive: true });
  const slice = apps.slice(OFFSET, OFFSET + LIMIT);
  let fetchedNow = 0;
  let cachedCount = 0;
  let rateLimited = false;
  const audited = [];

  for (const target of slice) {
    const cacheExists = fs.existsSync(path.join(CACHE_DIR, `${target.appId}.json`));
    if (!cacheExists && !REPLAY_ONLY && fetchedNow >= MAX_FETCH) continue;
    try {
      const { status, data } = await fetchAndCacheGame(target);
      if (status === 'cached') cachedCount++;
      else if (status.startsWith('fetched')) fetchedNow++;
      if (data) audited.push(auditSnapshot(data));
    } catch (err) {
      if (err.status === 429) {
        console.error(`[429] Rate limited at appid ${target.appId}, stopping fetch gracefully.`);
        rateLimited = true;
        break;
      }
      audited.push({ appId: target.appId, group: target.group, name: target.name, fetchStatus: 'error', errors: [err.message], flags: [], tiers: {}, offerKinds: {}, dlcCategories: {} });
    }
    if ((fetchedNow + cachedCount) % 25 === 0) {
      console.error(`progress: total=${audited.length} fetched=${fetchedNow} cached=${cachedCount}`);
    }
  }

  const okGames = audited.filter((r) => r.fetchStatus === 'ok');
  const tierTotals = {};
  const kindTotals = {};
  const flagTotals = {};
  const catTotals = {};
  const groupTotals = {};
  const errorGames = [];

  for (const r of audited) {
    groupTotals[r.group] = (groupTotals[r.group] || 0) + 1;
    if (r.errors.length > 0) errorGames.push({ appId: r.appId, name: r.name, errors: r.errors });
    for (const [k, v] of Object.entries(r.tiers)) tierTotals[k] = (tierTotals[k] || 0) + v;
    for (const [k, v] of Object.entries(r.offerKinds)) kindTotals[k] = (kindTotals[k] || 0) + v;
    for (const [k, v] of Object.entries(r.dlcCategories)) catTotals[k] = (catTotals[k] || 0) + v;
    for (const f of r.flags) flagTotals[f] = (flagTotals[f] || 0) + 1;
  }

  const summary = {
    ranAt: new Date().toISOString(),
    selectedTotal: apps.length,
    auditedTotal: audited.length,
    okCount: okGames.length,
    unavailableCount: audited.length - okGames.length,
    fetchedNow,
    cachedCount,
    rateLimited,
    groupTotals,
    dataTrustTotals: okGames.reduce((acc, g) => {
      acc[g.dataTrust || 'null'] = (acc[g.dataTrust || 'null'] || 0) + 1;
      return acc;
    }, {}),
    tierTotals,
    kindTotals,
    catTotals,
    flagTotals,
    errorCount: errorGames.length,
    errorGames: errorGames.slice(0, 30),
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
