import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:8788';
const EXEC_PATH = process.env.CHROME_EXE;
const SHOT_DIR = './screenshots';
const PROXY_SERVER = process.env.PW_PROXY || undefined;

const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 360, height: 740 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];

async function run() {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    executablePath: EXEC_PATH,
    ...(PROXY_SERVER ? { proxy: { server: PROXY_SERVER, bypass: '127.0.0.1,localhost' } } : {}),
  });

  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const t = msg.text();
      if (!t.includes('404 (Not Found)')) errors.push(`console.error: ${t}`);
    }
  });

  try {
    // 1) Fresh homepage checks (new user, empty localStorage)
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => document.body.textContent?.includes('211,123'),
      { timeout: 10000 },
    );

    const homeText = await page.textContent('main');
    assert.ok(!homeText?.includes('已收录游戏'), 'Homepage MUST NOT show 已收录游戏!');
    assert.equal(await page.locator('.game-tile').count(), 0, 'Homepage MUST NOT render fixed 5 game cards!');
    assert.equal(await page.locator('.hero-visual').count(), 0, 'Homepage MUST NOT render promo featured card!');
    assert.ok(!homeText?.includes('最近查看'), 'New user MUST NOT see empty 最近查看 placeholder!');
    assert.ok(!/localStorage|\bD1\b|\bAPI\b|精校/.test(homeText || ''), `Dev jargon found on homepage: ${homeText}`);

    // Empty search focus MUST NOT show 5 curated games
    const searchInput = page.locator('input[type="search"]');
    await searchInput.click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.search-dropdown').count(), 0, 'Empty search box MUST NOT display default 5 curated games!');

    // Verify /api/search?q= returns empty array
    const emptyApi = await page.evaluate(async () => {
      const r = await fetch('/api/search?q=&region=CN');
      return r.json();
    });
    assert.equal(emptyApi.results.length, 0, '/api/search?q= MUST return empty results!');
    assert.equal(emptyApi.totalIndexed, 211123, '/api/search totalIndexed must match real D1 count 211,123!');

    // Search by name -> finds Balatro
    await searchInput.fill('Balatro');
    await page.waitForSelector('.search-dropdown .search-option', { timeout: 10000 });
    const balatroText = await page.textContent('.search-dropdown');
    assert.ok(balatroText?.includes('Balatro'), `Name search missed Balatro: ${balatroText}`);

    // Search by AppID -> finds HITMAN WoA
    await searchInput.fill('1659040');
    await page.waitForTimeout(300);
    const idText = await page.textContent('.search-dropdown');
    assert.ok(idText?.includes('1659040'), `AppID search missed 1659040: ${idText}`);

    // Search by Steam URL -> shows direct query for BL3
    await searchInput.fill('https://store.steampowered.com/app/397540/');
    await page.waitForTimeout(300);
    const urlText = await page.textContent('.search-dropdown');
    assert.ok(urlText?.includes('397540'), `URL search missed 397540: ${urlText}`);

    // Clear search and capture 1440px homepage
    await searchInput.fill('');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(SHOT_DIR, 'home-v132-1440.png') });

    // Responsive check across all 8 viewports (320px–1440px)
    const vpReport = [];
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(120);
      const metrics = await page.evaluate(() => {
        const h1 = document.querySelector('#hero-heading');
        const range = document.createRange();
        range.selectNodeContents(h1);
        return {
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          h1Lines: range.getClientRects().length,
        };
      });
      assert.equal(metrics.scrollW <= metrics.innerW + 1, true, `Overflow at ${vp.width}: ${JSON.stringify(metrics)}`);
      assert.equal(metrics.h1Lines, 1, `Headline wrapped at ${vp.width}: ${metrics.h1Lines} lines`);
      vpReport.push({ w: vp.width, ...metrics });
      if (vp.width === 390) await page.screenshot({ path: path.join(SHOT_DIR, 'home-v132-390.png') });
      if (vp.width === 320) await page.screenshot({ path: path.join(SHOT_DIR, 'home-v132-320.png') });
    }
    console.log('V132_HOME_VP_REPORT:', JSON.stringify(vpReport));

    // 2) Live Borderlands 3 (397540)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/game/397540/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#game-title', { timeout: 35000 });
    await page.waitForTimeout(300);
    await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
    await page.waitForTimeout(200);
    const bl3Verdict = (await page.textContent('.primary-verdict-card')) || '';
    assert.ok(bl3Verdict.includes('67.83'), `BL3 playable expected official ¥67.83 (bundle/94516), got: ${bl3Verdict}`);
    assert.ok(bl3Verdict.includes('无主之地3：终极版'), `BL3 playable expected true identity 无主之地3：终极版, got: ${bl3Verdict}`);
    assert.ok(bl3Verdict.includes('估算'), `BL3 complete bundle must be labeled 估算, got: ${bl3Verdict}`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'bl3-v132-1440.png') });

    // Check BL3 Super Deluxe Edition is 'deluxe' (preset 有超级豪华版 present!), bundle/94516 is 'deluxe' at ¥67.83, bundle/92025 is 'collection'
    const bl3Presets = (await page.locator('[aria-label="选择已拥有版本"] button.filter-pill').allTextContents()).map((s) => s.trim());
    assert.ok(bl3Presets.includes('有超级豪华版'), `BL3 presets must include 有超级豪华版! Got: ${JSON.stringify(bl3Presets)}`);
    const bl3Api = await page.evaluate(async () => (await fetch('/api/games/397540?region=CN')).json());
    const sde = bl3Api.game?.offers?.find((o) => o.id === 'sub/427289');
    const ultBun = bl3Api.game?.offers?.find((o) => o.id === 'bundle/94516');
    const panBun = bl3Api.game?.offers?.find((o) => o.id === 'bundle/92025');
    assert.equal(sde?.editionTier, 'deluxe', `sub/427289 Super Deluxe must be 'deluxe', got: ${sde?.editionTier}`);
    assert.equal(ultBun?.editionTier, 'deluxe', `bundle/94516 must be single-game 'deluxe', got: ${ultBun?.editionTier}`);
    assert.equal(ultBun?.prices?.CN?.priceMinor, 6783, `bundle/94516 official price must be 6783, got: ${ultBun?.prices?.CN?.priceMinor}`);
    assert.equal(panBun?.editionTier, 'collection', `bundle/92025 must be 'collection', got: ${panBun?.editionTier}`);

    // 3) Live DOOM Eternal (782330) — Official Steam store truth (BUG-01 + BUG-04):
    //    sub/370432 contains app/1098291 (store page explicitly requires base game) + app/4764470 (DLC bubble) -> requires ['app/782330'].
    //    sub/370438 (Part Two only, app/1098293) is HTML-verified standalone -> requires [], grantsBaseCampaign === false!
    await page.goto(`${BASE_URL}/game/782330/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#game-title', { timeout: 35000 });
    await page.waitForFunction(
      () => !document.querySelector('.trial-banner')?.textContent?.includes('正在补全 DLC'),
      { timeout: 35000 },
    ).catch(() => {});
    await page.waitForTimeout(300);
    const doomPresets = await page.locator('[aria-label="选择已拥有版本"] button.filter-pill').allTextContents();
    assert.deepEqual(doomPresets.map((s) => s.trim()), ['未购买', '有标准版', '有豪华版']);
    const doomApi = await page.evaluate(async () => (await fetch('/api/games/782330?region=CN')).json());
    const agExp = doomApi.game?.offers?.find((o) => o.id === 'sub/370432');
    const ag2 = doomApi.game?.offers?.find((o) => o.id === 'sub/370438');
    const ent1098291 = doomApi.game?.entitlements?.find((e) => e.id === 'app/1098291');
    assert.deepEqual(agExp?.requires, ['app/782330'], `DOOM Eternal Ancient Gods Expansion Pack (sub/370432) MUST require app/782330, got: ${JSON.stringify(agExp?.requires)}`);
    assert.ok(!ent1098291?.shortDesc?.includes('无需主游戏本体'), `app/1098291 MUST NOT claim 无需主游戏本体, got: ${ent1098291?.shortDesc}`);
    assert.equal(ag2?.grantsBaseCampaign, false, `DOOM Part Two (sub/370438) must not claim to grant base campaign`);
    assert.deepEqual(ag2?.requires, [], `DOOM Eternal Ancient Gods Part Two (sub/370438) standalone must have requires=[], got: ${JSON.stringify(ag2?.requires)}`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'doom-v132-1440.png') });

    // 4) Dynamic recent browsing history now appears on homepage!
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    const homeAfterVisit = await page.textContent('main');
    assert.ok(homeAfterVisit?.includes('最近查看'), 'Homepage should show 最近查看 after visiting dynamic games!');
    assert.ok(homeAfterVisit?.includes('DOOM Eternal'), '最近查看 should include visited dynamic game DOOM Eternal!');

    assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
    console.log('V132_E2E_ALL_PASSED: Search-first homepage (211,123), empty search clean, dynamic recent, 8 viewports, BL3 & DOOM verified!');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('[E2E V1.3.2] FAILED:', err);
  process.exit(1);
});
