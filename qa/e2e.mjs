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

function attachListeners(page) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      // Ignore third-party Steam CDN image load failures or intentional 404 test route logs
      if (txt.includes('steamstatic.com')) return;
      if (txt.includes('404 (Not Found)')) return;
      consoleErrors.push(txt);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
}

try {
  // === 1. Full end-to-end user flow ===
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await ctx.newPage();
  attachListeners(page);

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#hero-heading');

  // Search "RE4"
  const searchInput = page.locator('input[role="combobox"]');
  await searchInput.fill('RE4');
  await page.waitForSelector('ul[role="listbox"] li[role="option"]');
  const firstOpt = await page.locator('ul[role="listbox"] li[role="option"]').first().innerText();
  assert.ok(firstOpt.includes('生化危机4'), `Expected RE4 in search results, got: ${firstOpt}`);

  // Press Enter -> lands on /game/2050650/
  await searchInput.press('Enter');
  await page.waitForURL('**/game/2050650/');
  await page.waitForSelector('#game-title');

  // Default: unowned + story -> Gold Edition ¥ 74.40
  let verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(verdict.includes('74.40'), `Expected default ¥ 74.40, got: ${verdict}`);

  // Switch to owns Base
  await page.getByRole('button', { name: '有标准版', exact: true }).click();
  await page.waitForTimeout(100);
  verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(verdict.includes('50.00'), `Expected Separate Ways ¥ 50.00, got: ${verdict}`);
  assert.ok(verdict.includes('逆命殊途'), `Expected Separate Ways title, got: ${verdict}`);

  // Switch to owns Gold Edition -> 无需再买
  await page.getByRole('button', { name: '有黄金版', exact: true }).click();
  await page.waitForTimeout(100);
  verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(verdict.includes('无需再买'), `Expected 无需再买, got: ${verdict}`);

  // Reload persistence
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.primary-verdict-card');
  verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(verdict.includes('无需再买'), `Expected reload persistence 无需再买, got: ${verdict}`);

  // Clear selection -> back to ¥ 74.40
  await page.getByRole('button', { name: '清除本游戏选择' }).click();
  await page.waitForTimeout(100);
  verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(verdict.includes('74.40'), `Expected reset to ¥ 74.40, got: ${verdict}`);

  // Copy share URL (privacy default excludes owned=)
  await page.getByRole('button', { name: '分享链接', exact: true }).click();
  await page.waitForTimeout(150);
  const sharedUrl = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(sharedUrl.includes('/game/2050650/'), `Bad share URL: ${sharedUrl}`);
  assert.ok(!sharedUrl.includes('owned='), `Privacy leak! owned= found in share URL: ${sharedUrl}`);

  // Independent session reopen
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page2 = await ctx2.newPage();
  attachListeners(page2);
  await page2.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('#game-title');
  const title2 = await page2.locator('#game-title').innerText();
  assert.ok(title2.includes('生化危机4'), `Unexpected reopened title: ${title2}`);
  await ctx2.close();

  // Check RE Village (1196590) -> Winters' Expansion ¥ 49.00
  await page.goto(`${BASE_URL}/game/1196590/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '有标准版', exact: true }).click();
  await page.waitForTimeout(100);
  const re8Verdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(re8Verdict.includes('49.00') && re8Verdict.includes('温特斯家的传续'), `Unexpected RE8 verdict: ${re8Verdict}`);

  // Check Cyberpunk 2077 (1091500) -> blocks Ultimate Edition together bundle
  await page.goto(`${BASE_URL}/game/1091500/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '有完整本体', exact: true }).click();
  await page.waitForTimeout(100);
  const cpVerdict = await page.locator('.primary-verdict-card').innerText();
  const cpBody = await page.locator('main').innerText();
  assert.ok(cpVerdict.includes('89.40'), `Expected CP2077 DLC ¥ 89.40, got: ${cpVerdict}`);
  assert.ok(cpBody.includes('必须一并购买'), 'Expected must-purchase-together warning');

  // Check "只看不同" toggle in comparison table
  await page.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'domcontentloaded' });
  const diffToggle = page.getByRole('button', { name: '只看不同', exact: true });
  await diffToggle.waitFor();
  const comparisonRows = page.locator('.compare-table:visible tbody tr');
  await comparisonRows.first().waitFor();
  const beforeRows = await comparisonRows.count();
  await diffToggle.click();
  await page.getByRole('button', { name: '✓ 只看不同', pressed: true }).waitFor();
  const afterRows = await comparisonRows.count();
  assert.ok(afterRows > 0 && afterRows <= beforeRows, `Diff toggle unexpected counts: ${beforeRows} -> ${afterRows}`);

  // Game tiles now live in saved games. Verify a real saved tile before measuring it.
  await page.getByRole('button', { name: '☆ 收藏', exact: true }).click();
  await page.getByRole('button', { name: '★ 已收藏', exact: true }).waitFor();
  await page.goto(`${BASE_URL}/saved/`, { waitUntil: 'domcontentloaded' });
  const tile = page.locator('.game-tile').filter({ hasText: '生化危机4' });
  await tile.waitFor();
  const savedTile = await tile.evaluate(el => ({
    radius: getComputedStyle(el).borderRadius,
    boxShadow: getComputedStyle(el).boxShadow,
  }));
  const savedPrice = await tile.locator('.price-num').first().evaluate(el => getComputedStyle(el).fontVariantNumeric);

  // Check uncataloged search on Home using a query absent from the full index.
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('input[role="combobox"]').fill('zz-no-such-steam-title-874214568');
  await page.getByRole('link', {name:'去 Steam 搜索'}).waitFor();
  const uncatText = await page.locator('ul[role="listbox"]').innerText();
  assert.ok(uncatText.includes('暂未搜到') && uncatText.includes('去 Steam 搜索'), `Expected uncataloged fallback, got: ${uncatText}`);

  // Check real 404 page
  // Dynamic app routes issue a real 404 after the first confirmed upstream miss.
  const unknown = await page.request.get(`${BASE_URL}/api/games/99999999?region=CN`);
  assert.equal((await unknown.json()).payload?.status, 'not_found');
  const nfRes = await page.goto(`${BASE_URL}/game/99999999/`, { waitUntil: 'domcontentloaded' });
  assert.equal(nfRes.status(), 404, 'Expected HTTP 404 on unknown AppID');

  // Check DESIGN.md computed styles on 1440px home & game page
  await page.goto(BASE_URL, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForSelector('#hero-heading');
  const homeDesign = await page.evaluate(() => {
    const cs = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        h: Math.round(r.height),
        w: Math.round(r.width),
        bg: s.backgroundColor,
        color: s.color,
        radius: s.borderRadius,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        lineHeight: s.lineHeight,
        boxShadow: s.boxShadow,
        tabular: s.fontVariantNumeric,
      };
    };
    return {
      nav: cs('header.primary-nav'),
      h1: cs('h1.display-xl'),
      search: cs('.hero-search-bar'),
      gameTileCount: document.querySelectorAll('.game-tile').length,
      footer: cs('footer.site-footer'),
      primaryBtn: cs('.btn-primary'),
      blueBandCount: document.querySelectorAll('.band-blue, footer.site-footer').length,
    };
  });

  await page.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForSelector('#game-title');
  const gameDesign = await page.evaluate(() => {
    const cs = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        h: Math.round(r.height),
        bg: s.backgroundColor,
        radius: s.borderRadius,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        tabular: s.fontVariantNumeric,
      };
    };
    return {
      commerceBtn: cs('.btn-commerce'),
      verdictPrice: cs('.verdict-total'),
      h1: cs('#game-title'),
    };
  });

  // Strict design assertions
  assert.equal(homeDesign.nav.h, 48, `nav height expected 48, got ${homeDesign.nav.h}`);
  assert.equal(homeDesign.nav.bg, 'rgb(0, 0, 0)', `nav bg expected black, got ${homeDesign.nav.bg}`);
  assert.equal(homeDesign.search.h, 56, `search height expected 56, got ${homeDesign.search.h}`);
  assert.equal(homeDesign.search.radius, '9999px', `search radius expected 9999px`);
  assert.equal(homeDesign.h1.fontSize, '54px', `1440 h1 expected 54px, got ${homeDesign.h1.fontSize}`);
  assert.equal(homeDesign.h1.fontWeight, '300', `h1 weight expected 300`);
  assert.equal(homeDesign.gameTileCount, 0);
  assert.equal(savedTile.radius, '8px', `game tile radius expected 8px`);
  assert.equal(savedTile.boxShadow, 'none', `resting card shadow expected none`);
  assert.equal(homeDesign.footer.bg, 'rgb(0, 112, 209)', `footer bg expected #0070d1`);
  assert.equal(homeDesign.blueBandCount, 1, `expected max 1 blue band per page`);
  assert.equal(gameDesign.commerceBtn.bg, 'rgb(213, 59, 0)', `commerce CTA expected #d53b00`);
  assert.equal(gameDesign.commerceBtn.h, 48, `commerce CTA height expected 48`);
  assert.ok(savedPrice.includes('tabular-nums'), 'prices must use tabular-nums');

  console.log('DESIGN_MEASUREMENTS_HOME:', JSON.stringify(homeDesign));
  console.log('DESIGN_MEASUREMENTS_GAME:', JSON.stringify(gameDesign));

  await ctx.close();

  // === 2. Multi-viewport responsive checks & screenshots ===
  const viewports = [
    { name: '1440', w: 1440, h: 900, save: true },
    { name: '1024', w: 1024, h: 768, save: false },
    { name: '768', w: 768, h: 1024, save: false },
    { name: '390', w: 390, h: 844, save: true },
    { name: '320', w: 320, h: 740, save: false },
  ];

  const overflowReport = [];
  for (const vp of viewports) {
    const vctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
    const vpage = await vctx.newPage();
    attachListeners(vpage);

    for (const [slug, urlPath] of [
      ['home', '/'],
      ['re4', '/game/2050650/'],
      ['notfound', '/game/99999999/'],
    ]) {
      await vpage.goto(`${BASE_URL}${urlPath}`, { waitUntil: vp.save ? 'networkidle' : 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await vpage.waitForTimeout(vp.save ? 1500 : 250);
      const metrics = await vpage.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        h1Size: document.querySelector('h1') ? getComputedStyle(document.querySelector('h1')).fontSize : null,
      }));
      overflowReport.push({ vp: vp.name, page: slug, ...metrics });
      assert.ok(
        metrics.scrollW <= metrics.innerW + 1,
        `Horizontal overflow at ${vp.name}px on ${slug}: scrollWidth=${metrics.scrollW} > innerWidth=${metrics.innerW}`,
      );

      if (vp.save && (slug === 'home' || slug === 're4')) {
        await vpage.screenshot({
          path: path.join(SCREENSHOT_DIR, `${slug}-${vp.name}.png`),
          fullPage: true,
        });
      }
    }

    await vctx.close();
  }

  console.log('RESPONSIVE_REPORT:', JSON.stringify(overflowReport));

  assert.equal(pageErrors.length, 0, `Page errors found: ${pageErrors.join('; ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors found: ${consoleErrors.join('; ')}`);
  console.log('E2E_ALL_PASSED: user flow, persistence, privacy share, 404, design tokens, 5 viewports OK.');
} finally {
  await browser.close();
}
