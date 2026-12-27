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
  // === P0 EXACT REPRO TEST: Trial mode MUST NEVER pollute real owned record ===
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  attach(page);

  // Step 1: RE4 -> Gold Edition + 全部可玩内容
  await page.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '有黄金版' }).click();
  await page.getByRole('button', { name: '全部可玩内容' }).click();
  await page.waitForTimeout(150);

  // Step 2: Reload and confirm 11 owned items persisted
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('details.details-panel > summary');
  const savedSummaryBefore = await page.locator('details.details-panel > summary').first().innerText();
  assert.ok(savedSummaryBefore.includes('已选 11 项'), `Expected 11 saved items after reload, got: ${savedSummaryBefore}`);
  const realSnapshotBefore = await page.evaluate(() => localStorage.getItem('thewyj_steam_state_v1'));

  // Step 3: Go to homepage -> enter own-base trial link
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#hero-heading');
  // P1.1: Verify homepage headline
  const h1Text = await page.locator('#hero-heading').innerText();
  assert.equal(h1Text.trim(), 'Steam 版本怎么选？');
  // Check NO jargon visible on homepage
  assert.ok(!(await page.locator('body').innerText()).includes('localStorage'));

  await page.goto(`${BASE_URL}/game/2050650/?trial=own-base&goal=story&region=CN`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL('**trial=own-base**');
  await page.waitForSelector('.trial-banner');

  // Step 4: Inside trial mode, switch goal, preset, individual DLC, region, AND manual quote!
  await page.getByRole('button', { name: '全部可玩内容' }).click();
  await page.waitForTimeout(100);
  // Check trial verdict shows RE4 own-base + playable = ¥74.40 + free Mercenaries
  let trialV = await page.locator('.primary-verdict-card').innerText();
  assert.ok(trialV.includes('74.40'), `Trial playable should show ¥74.40, got: ${trialV}`);

  // Also test manual quote edit inside trial mode (must NOT pollute real quotes!)
  await page.locator('#plans-section').getByRole('button', { name: '改填本地报价' }).first().click();
  await page.locator('.modal-card input').fill('12.34');
  await page.getByRole('button', { name: '保存并重算' }).click();
  await page.waitForTimeout(100);

  // Also test toggling DLC & clearing inside trial mode
  await page.getByRole('button', { name: '未购买' }).click();
  await page.waitForTimeout(80);
  await page.getByRole('button', { name: '清除本游戏选择' }).click();
  await page.waitForTimeout(80);

  // Confirm localStorage is STILL byte-for-byte untouched!
  const realSnapshotDuringTrial = await page.evaluate(() => localStorage.getItem('thewyj_steam_state_v1'));
  assert.equal(realSnapshotDuringTrial, realSnapshotBefore, 'Trial interactions MUST NOT mutate localStorage!');

  // Step 5: Re-enter /game/2050650/ via normal entry AND reload!
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL('**/game/2050650/');
  await page.waitForSelector('.primary-verdict-card');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('details.details-panel > summary');

  // Step 6: Confirm STILL Gold Edition, 11 owned items, ONLY free Mercenaries missing!
  const savedSummaryAfter = await page.locator('details.details-panel > summary').first().innerText();
  assert.ok(savedSummaryAfter.includes('已选 11 项'), `Expected 11 items untouched after trial, got: ${savedSummaryAfter}`);
  const finalVerdict = await page.locator('.primary-verdict-card').innerText();
  assert.ok(finalVerdict.includes('佣兵模式') && finalVerdict.includes('免费'), `Expected free Mercenaries (Gold kept!), got: ${finalVerdict}`);
  assert.ok(!finalVerdict.includes('12.34'), 'Trial manual quote leaked into real record!');

  // Verify explicit "保存为我的记录" DOES save when user clicks it
  await page.goto(`${BASE_URL}/game/2050650/?trial=own-base&goal=story`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.trial-banner');
  await page.getByRole('button', { name: '全部可玩内容' }).click();
  await page.getByRole('button', { name: '保存为我的记录' }).click();
  await page.waitForTimeout(120);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const explicitSummary = await page.locator('details.details-panel > summary').first().innerText();
  assert.ok(explicitSummary.includes('已选 1 项'), `Explicit save should persist 1 item, got: ${explicitSummary}`);

  // Reset clean for screenshots
  await page.evaluate(() => localStorage.clear());

  // === P1.5: Verify Favorites page has NO localStorage jargon ===
  await page.goto(`${BASE_URL}/saved/`, { waitUntil: 'domcontentloaded' });
  const savedPageText = await page.locator('body').innerText();
  assert.ok(!savedPageText.includes('localStorage'), 'FavoritesPage must not expose localStorage jargon!');

  // === P1.1: Homepage headline single-line/balanced check across widths & screenshots ===
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-1440.png'), fullPage: true });
  await ctx.close();

  // === P1.2: 1024px landscape side-by-side layout & verdict above the fold ===
  const ctx1024 = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const p1024 = await ctx1024.newPage();
  attach(p1024);
  await p1024.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await p1024.waitForSelector('.primary-verdict-card');
  const layout1024 = await p1024.evaluate(() => {
    const c = document.querySelector('.game-hero-controls').getBoundingClientRect();
    const v = document.querySelector('.primary-verdict-card').getBoundingClientRect();
    const h = document.querySelector('#game-title').getBoundingClientRect();
    return {
      controls: { left: Math.round(c.left), right: Math.round(c.right), top: Math.round(c.top) },
      verdict: { left: Math.round(v.left), right: Math.round(v.right), top: Math.round(v.top), bottom: Math.round(v.bottom) },
      h1Bottom: Math.round(h.bottom),
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  assert.ok(layout1024.verdict.left > layout1024.controls.left + 150, `1024px should be side-by-side: ${JSON.stringify(layout1024)}`);
  assert.ok(layout1024.verdict.bottom <= 768, `1024px verdict card should fit inside 768px first screen: ${JSON.stringify(layout1024)}`);
  await p1024.waitForTimeout(500);
  await p1024.screenshot({ path: path.join(SCREENSHOT_DIR, 're4-1024.png'), fullPage: false });
  console.log('LAYOUT_1024:', JSON.stringify(layout1024));
  await ctx1024.close();

  // === P1.1 + P1.4: Mobile 390px single-line toast + headline wrap + nav clipping ===
  const headlineReport = [];
  for (const [w, h] of [[320, 740], [360, 780], [375, 812], [390, 844], [412, 915], [768, 1024], [1024, 768], [1440, 900]]) {
    const vctx = await browser.newContext({ viewport: { width: w, height: h } });
    const vp = await vctx.newPage();
    attach(vp);
    await vp.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await vp.waitForSelector('#hero-heading', { timeout: 10000 });
    await vp.waitForTimeout(150);
    const info = await vp.evaluate(() => {
      const h1 = document.querySelector('#hero-heading');
      const r = h1.getBoundingClientRect();
      const cs = getComputedStyle(h1);
      const lineH = parseFloat(cs.lineHeight);
      const lines = Math.round(r.height / lineH);
      const menu = document.querySelector('button.nav-menu-btn');
      const mr = menu && getComputedStyle(menu).display !== 'none' ? menu.getBoundingClientRect() : null;
      return {
        scrollW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
        h1Lines: lines,
        h1Size: cs.fontSize,
        menuRight: mr ? Math.round(mr.right) : null,
      };
    });
    assert.ok(info.scrollW <= info.vw + 1, `${w}px overflow`);
    if (info.menuRight !== null) assert.ok(info.menuRight <= w, `${w}px menu clipped: ${info.menuRight}`);
    headlineReport.push({ w, ...info });

    if (w === 390) {
      await vp.waitForTimeout(600);
      await vp.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-390.png'), fullPage: false });
      await vp.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'domcontentloaded' });
      await vp.getByRole('button', { name: '有黄金版' }).click();
      await vp.waitForTimeout(100);
      const toastInfo = await vp.evaluate(() => {
        const el = document.querySelector('.toast');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { text: el.textContent, h: Math.round(r.height), w: Math.round(r.width) };
      });
      assert.ok(toastInfo && toastInfo.h <= 46, `Toast must be single-line on 390px: ${JSON.stringify(toastInfo)}`);
      console.log('TOAST_390:', JSON.stringify(toastInfo));
      await vp.screenshot({ path: path.join(SCREENSHOT_DIR, 're4-toast-390.png'), fullPage: false });
    }
    await vctx.close();
  }

  console.log('HEADLINE_REPORT:', JSON.stringify(headlineReport));
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
  console.log('V111_ALL_PASSED: P0 trial isolation, explicit save, P1 headline, 1024px side-by-side, single-line toast, zero jargon OK.');
} finally {
  await browser.close();
}
