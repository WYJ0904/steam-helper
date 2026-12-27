import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:8788';
const SCREENSHOT_DIR =
  process.env.SCREENSHOT_DIR ||
  './screenshots';
const PW_PATH =
  process.env.PLAYWRIGHT_CORE ||
  './node_modules/playwright-core/index.mjs';
const CHROME_EXE =
  process.env.CHROME_EXE;

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const pwMod = await import(pathToFileURL(PW_PATH).href);
const chromium = pwMod.chromium || pwMod.default?.chromium;

const browser = await chromium.launch({
  executablePath: fs.existsSync(CHROME_EXE) ? CHROME_EXE : undefined,
  headless: true,
  args: process.env.PW_PROXY ? [`--proxy-server=${process.env.PW_PROXY}`] : [],
});

const consoleErrors = [];
const pageErrors = [];
function attach(page) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const t = msg.text();
      if (t.includes('steamstatic.com') || t.includes('404 (Not Found)')) return;
      consoleErrors.push(t);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
}

try {
  // === 1. API contract checks ===
  const health = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.ok(health.searchableCount >= 70, `Expected >=70 indexed games, got ${health.searchableCount}`);

  const coverage = await (await fetch(`${BASE_URL}/api/coverage`)).json();
  console.log('COVERAGE_API:', JSON.stringify(coverage));

  // Invalid / SSRF URL blocked
  const badSearch = await fetch(`${BASE_URL}/api/search?q=${encodeURIComponent('https://evil.example/app/2050650/')}`);
  assert.equal(badSearch.status, 400);

  // Numeric & alias search
  const num2077 = await (await fetch(`${BASE_URL}/api/search?q=2077&region=CN`)).json();
  assert.ok(num2077.results.some((r) => r.appid === 1091500), '2077 should match Cyberpunk 2077');
  const aliasRe8 = await (await fetch(`${BASE_URL}/api/search?q=${encodeURIComponent('生化8')}&region=CN`)).json();
  assert.ok(aliasRe8.results.some((r) => r.appid === 1196590), '生化8 should match RE Village');

  // sub/ and bundle/ IDs separated from game AppID
  const subDirect = await (await fetch(`${BASE_URL}/api/search?q=${encodeURIComponent('https://store.steampowered.com/sub/994065/')}`)).json();
  assert.equal(subDirect.directInput?.kind, 'sub');
  assert.equal(subDirect.directInput?.id, 994065);
  const bundleDirect = await (await fetch(`${BASE_URL}/api/search?q=${encodeURIComponent('https://store.steampowered.com/bundle/31394/')}`)).json();
  assert.equal(bundleDirect.directInput?.kind, 'bundle');
  assert.equal(bundleDirect.directInput?.id, 31394);

  // === 2. Real browser test: TWO games OUTSIDE the 70-item candidate list! ===
  // Game A: Balatro (2379780) via NAME search
  // Game B: Vampire Survivors (1794680) via STEAM URL
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  attach(page);

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#hero-heading');
  const searchInput = page.locator('input[role="combobox"]');
  await searchInput.fill('Balatro');
  await page.waitForSelector('ul[role="listbox"] li[role="option"]', { timeout: 10000 });
  await page.waitForTimeout(450);
  const balatroOpt = page.locator('ul[role="listbox"] li[role="option"]', { hasText: 'Balatro' }).first();
  await balatroOpt.dispatchEvent('mousedown');
  await page.waitForURL('**/game/2379780/');
  await page.waitForSelector('aside.primary-verdict-card', { timeout: 15000 });
  const balatroText = await page.locator('main').innerText();
  assert.ok(balatroText.includes('Balatro'), `Expected Balatro on dynamic page, got: ${balatroText.slice(0, 200)}`);
  assert.ok(balatroText.includes('¥') || balatroText.includes('待核价'), 'Expected CNY price or honest pending label');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'balatro-dynamic-1440.png'), fullPage: true });

  // Verify second visit hits persistent D1 cache!
  const b2 = await (await fetch(`${BASE_URL}/api/games/2379780?region=CN`)).json();
  assert.equal(b2.payload?.cache, 'hit', `Expected D1 cache hit on second call, got: ${JSON.stringify(b2.payload?.cache)}`);
  assert.equal(b2.payload?.cacheLayer, 'd1');

  // Verify direct refresh works on dynamic game
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('aside.primary-verdict-card', { timeout: 10000 });
  assert.ok((await page.locator('main').innerText()).includes('Balatro'));

  // Game B: Vampire Survivors (1794680) via pasted Steam store URL
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('input[role="combobox"]').fill('https://store.steampowered.com/app/1794680/Vampire_Survivors/');
  await page.waitForTimeout(300);
  await page.locator('input[role="combobox"]').press('Enter');
  await page.waitForURL('**/game/1794680/');
  await page.waitForSelector('aside.primary-verdict-card', { timeout: 15000 });
  const vsText = await page.locator('main').innerText();
  assert.ok(vsText.includes('Vampire Survivors') || vsText.includes('吸血鬼幸存者'), `Expected Vampire Survivors, got: ${vsText.slice(0, 200)}`);
  assert.ok(vsText.includes('DLC'), 'Expected discovered DLC section');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'vampire-dynamic-1440.png'), fullPage: true });

  // Cross-region US isolation check
  const balatroUs = await (await fetch(`${BASE_URL}/api/games/2379780?region=US`)).json();
  if (balatroUs.payload?.samplePrice) {
    assert.equal(balatroUs.payload.samplePrice.currency, 'USD');
  }

  // DLC link check (RE4 Separate Ways 2109300)
  const dlcRes = await (await fetch(`${BASE_URL}/api/games/2109300?region=CN`)).json();
  assert.equal(dlcRes.payload?.status, 'dlc');
  assert.equal(dlcRes.payload?.parentAppId, 2050650);

  // Genuine invalid Steam AppID returns 404
  const invalidRes = await fetch(`${BASE_URL}/api/games/999999999?region=CN`);
  assert.equal(invalidRes.status, 404);

  // === 3. 320px–1440px hero search, submit, menu, and visual bounding box checks ===
  const viewports = [
    [320, 740], [360, 780], [375, 812], [390, 844], [412, 915], [768, 1024], [1024, 768], [1440, 900],
  ];
  const geo = [];
  for (const [w, h] of viewports) {
    const vctx = await browser.newContext({ viewport: { width: w, height: h } });
    const vp = await vctx.newPage();
    attach(vp);
    await vp.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await vp.waitForTimeout(250);
    const box = await vp.evaluate(() => {
      const r = (s) => {
        const el = document.querySelector(s);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) };
      };
      return {
        vw: window.innerWidth,
        scrollW: document.documentElement.scrollWidth,
        grid: r('.hero-search-center'),
        searchBar: r('.hero-search-bar'),
        searchInput: r('input[role="combobox"]'),
        submit: r('.hero-search-submit'),
        menu: getComputedStyle(document.querySelector('button.nav-menu-btn')).display !== 'none' ? r('button.nav-menu-btn') : null,
      };
    });
    assert.ok(box.scrollW <= box.vw + 1, `${w}px scrollWidth overflow: ${box.scrollW} > ${box.vw}`);
    assert.ok(box.grid && box.grid.left >= 0 && box.grid.right <= box.vw, `${w}px hero container clipped: ${JSON.stringify(box.grid)}`);
    assert.ok(box.searchBar && box.searchBar.right <= box.vw, `${w}px searchBar clipped: ${JSON.stringify(box.searchBar)}`);
    assert.ok(box.searchInput && box.searchInput.left >= 0 && box.searchInput.h >= 44, `${w}px searchInput invalid bounds: ${JSON.stringify(box.searchInput)}`);
    assert.ok(box.submit && box.submit.right <= box.vw && box.submit.h >= 44, `${w}px search submit clipped or <44px: ${JSON.stringify(box.submit)}`);
    assert.ok(box.searchInput.right <= box.submit.left + 1, `${w}px searchInput overlaps submit button: ${JSON.stringify({ input: box.searchInput, submit: box.submit })}`);
    if (box.menu) assert.ok(box.menu.right <= box.vw, `${w}px menu clipped: ${JSON.stringify(box.menu)}`);
    geo.push({ w, submitRight: box.submit.right, searchW: box.searchBar.w, inputW: box.searchInput.w, gridW: box.grid.w, menuRight: box.menu?.right ?? null });

    if (w === 320) {
      await vp.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-320.png'), fullPage: false });
    }
    await vctx.close();
  }
  console.log('V12_GEO_REPORT:', JSON.stringify(geo));

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
  console.log('V12_E2E_ALL_PASSED: Balatro (name), Vampire Survivors (URL), D1 cache hit, DLC redirect, sub/bundle separation, 320-1440px hero bounds OK.');
} finally {
  await browser.close();
}
