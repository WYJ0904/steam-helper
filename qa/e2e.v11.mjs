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
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  attach(page);

  // === 1. Homepage V1.1 checks ===
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.waitForSelector('#hero-heading');
  const h1Text = await page.locator('#hero-heading').innerText();
  assert.equal(h1Text.trim(), 'Steam 版本怎么选？');
  const homeBody = await page.locator('body').innerText();
  assert.ok(!homeBody.includes('为什么不用猜版本名'), 'old 3-card promo band must be removed');
  const placeholder = await page.locator('input[role="combobox"]').getAttribute('placeholder');
  assert.equal(placeholder, '输入游戏名、AppID 或 Steam 商店链接');
  assert.equal(await page.locator('.game-tile').count(), 0, 'V1.3.2 homepage removes fixed 5-game cards');
  assert.ok(!homeBody.includes('已收录游戏'), 'V1.3.2 homepage removes 已收录游戏 label');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-1440.png'), fullPage: true });

  // Click trial link -> should NOT overwrite localStorage
  await page.evaluate(() => localStorage.clear());
  // Navigate directly to RE4 trial (homepage no longer has featured promo card in V1.3.2)
  await page.goto(`${BASE_URL}/game/2050650/?trial=own-base&goal=story&region=CN`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL('**/game/2050650/**');
  await page.waitForSelector('.primary-verdict-card');
  const trialText = await page.locator('.primary-verdict-card').innerText();
  assert.ok(trialText.includes('50.00') && trialText.includes('逆命殊途'), `Trial expected ¥50 Separate Ways, got: ${trialText}`);
  const storedAfterTrial = await page.evaluate(() => JSON.parse(localStorage.getItem('thewyj_steam_state_v1') || '{}'));
  assert.ok(!storedAfterTrial.games?.['2050650'], 'Trial mode must NOT persist owned state to localStorage');

  // === 2. Metro Exodus V1.1 real UI click sequence ===
  await page.goto(`${BASE_URL}/game/412020/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '有标准版' }).click();
  await page.waitForTimeout(80);
  let v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('11.70') && v.includes('扩展季票'), `Expected Season Pass ¥11.70, got: ${v}`);
  const plansTxt = await page.locator('#plans-section').innerText();
  assert.ok(plansTxt.includes('12.90'), 'Expected separate DLC alternative ¥12.90');

  // Open detailed checklist
  await page.locator('details.details-panel > summary').first().click();
  const passCheckbox = page.locator('label.check-row', { hasText: '扩展季票（Expansion Pass）' }).locator('input[type="checkbox"]');
  const twoColCheckbox = page.locator('label.check-row', { hasText: '两位上校（The Two Colonels）' }).locator('input[type="checkbox"]');
  const samCheckbox = page.locator('label.check-row', { hasText: "山姆的故事（Sam's Story）" }).locator('input[type="checkbox"]');

  // Check season pass -> both DLCs show 季票已含 & verdict ¥0 无需再买 (no purchase button)
  await passCheckbox.check();
  await page.waitForTimeout(100);
  assert.equal(await twoColCheckbox.isChecked(), true, 'Two Colonels should auto-show checked');
  assert.equal(await samCheckbox.isChecked(), true, 'Sam Story should auto-show checked');
  const twoColRow = await page.locator('label.check-row', { hasText: '两位上校（The Two Colonels）' }).innerText();
  assert.ok(twoColRow.includes('季票已含'), `Expected 季票已含 label, got: ${twoColRow}`);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('无需再买') && v.includes('0.00'), `Expected ¥0 无需再买, got: ${v}`);
  assert.equal(await page.locator('.primary-verdict-card .btn-commerce').count(), 0, 'Must hide buy button when satisfied');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'metro-seasonpass-1440.png'), fullPage: true });

  // Reload persistence check
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.primary-verdict-card');
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('无需再买') && v.includes('0.00'), `Expected persisted ¥0 after reload, got: ${v}`);

  // Re-open checklist: uncheck season pass -> check Two Colonels -> check season pass -> uncheck season pass
  await page.locator('details.details-panel > summary').first().click();
  await passCheckbox.uncheck();
  await page.waitForTimeout(80);
  await twoColCheckbox.check();
  await page.waitForTimeout(80);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('7.20') && v.includes('山姆的故事'), `Expected only Sam Story ¥7.20, got: ${v}`);

  await passCheckbox.check();
  await page.waitForTimeout(80);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('无需再买'), 'Season pass + Two Colonels should be satisfied');

  await passCheckbox.uncheck();
  await page.waitForTimeout(80);
  assert.equal(await twoColCheckbox.isChecked(), true, 'Unchecking season pass must PRESERVE directly checked Two Colonels');
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('7.20') && v.includes('山姆的故事'), `After uncheck pass, only Sam Story ¥7.20 expected, got: ${v}`);

  // Check Sam's Story too -> both standalone DLCs owned -> ¥0, no season pass recommended
  await samCheckbox.check();
  await page.waitForTimeout(80);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('无需再买') && v.includes('0.00'), 'Owning both standalone DLCs should satisfy story');

  // === 3. RE4 V1.1 real UI checks & button contrast ===
  await page.goto(`${BASE_URL}/game/2050650/`, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.getByRole('button', { name: '未购买' }).click();
  await page.waitForTimeout(100);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('74.40') && v.includes('省 ¥ 25.10'), `RE4 unowned story expected ¥74.40 / 省 ¥25.10, got: ${v}`);

  // Verify commerce button text color is WHITE (NOT #53b1ff!)
  const btnColors = await page.evaluate(() => {
    const el = document.querySelector('.primary-verdict-card a.btn-commerce');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { color: cs.color, bg: cs.backgroundColor };
  });
  assert.deepEqual(btnColors, { color: 'rgb(255, 255, 255)', bg: 'rgb(213, 59, 0)' }, `Commerce button contrast bug: ${JSON.stringify(btnColors)}`);

  // Default comparison table columns for RE4 = Standard Edition & Gold Edition
  const ths = await page.locator('.compare-table thead th').allInnerTexts();
  assert.ok(ths[2]?.includes('标准版') && ths[3]?.includes('黄金版'), `RE4 default compare cols should be 标准版 & 黄金版, got: ${JSON.stringify(ths)}`);

  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 're4-1440.png'), fullPage: true });

  // Verify alternative card does NOT repeat 已核实方案中最低
  const altTxt = await page.locator('.plan-card:not(.is-primary)').first().innerText();
  assert.ok(!altTxt.includes('已核实方案中最低'), 'Alternative card must not repeat 已核实方案中最低');

  // RE4 Gold Edition + story -> ¥0 无需再买
  await page.getByRole('button', { name: '有黄金版' }).click();
  await page.waitForTimeout(80);
  v = await page.locator('.primary-verdict-card').innerText();
  assert.ok(v.includes('无需再买') && v.includes('0.00'));

  // RE4 Gold Edition + 全部可玩内容 -> ONLY free Mercenaries, button 去 Steam 免费领取, NO ¥146.16 trilogy
  await page.getByRole('button', { name: '全部可玩内容' }).click();
  await page.waitForTimeout(80);
  v = await page.locator('.primary-verdict-card').innerText();
  const fullMain = await page.locator('#plans-section').innerText();
  assert.ok(v.includes('佣兵模式') && v.includes('去 Steam 免费领取'), `Expected free Mercenaries claim, got: ${v}`);
  assert.ok(!fullMain.includes('146.16'), 'Must NOT recommend ¥146.16 trilogy');

  // RE4 Standard Edition + 全部可玩内容 -> multi-step button 查看领取与购买步骤 (blue #0070d1)
  await page.getByRole('button', { name: '有标准版' }).click();
  await page.waitForTimeout(300);
  const stepBtn = await page.evaluate(() => {
    const el = document.querySelector('.primary-verdict-card a.btn-primary');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { text: el.textContent?.trim(), bg: cs.backgroundColor, color: cs.color, href: el.getAttribute('href') };
  });
  assert.equal(stepBtn?.text, '查看领取与购买步骤');
  assert.equal(stepBtn?.href, '#plans-section');
  assert.equal(stepBtn?.bg, 'rgb(0, 112, 209)');
  assert.equal(stepBtn?.color, 'rgb(255, 255, 255)');

  await ctx.close();

  // === 4. ALL 8 viewports geometry & clipping check ===
  const viewports = [
    { name: '320', w: 320, h: 740 },
    { name: '360', w: 360, h: 780 },
    { name: '375', w: 375, h: 812 },
    { name: '390', w: 390, h: 844 },
    { name: '412', w: 412, h: 915 },
    { name: '768', w: 768, h: 1024 },
    { name: '1024', w: 1024, h: 768 },
    { name: '1440', w: 1440, h: 900 },
  ];

  const geoReport = [];
  for (const vp of viewports) {
    const vctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
    const vpage = await vctx.newPage();
    attach(vpage);

    for (const [slug, p] of [
      ['home', '/'],
      ['re4', '/game/2050650/'],
    ]) {
      await vpage.goto(`${BASE_URL}${p}`, { waitUntil: 'domcontentloaded' });
      await vpage.waitForTimeout(250);
      const check = await vpage.evaluate((isMobile) => {
        const vw = window.innerWidth;
        const rectInfo = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return null;
          return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
        };
        const nav = rectInfo('header.primary-nav');
        const region = rectInfo('select.region-select');
        const menu = isMobile ? rectInfo('button.nav-menu-btn') : null;
        const brand = rectInfo('a.brand-wordmark');
        const toggleTop = rectInfo('.hero-toggle-block');
        const verdict = rectInfo('.primary-verdict-card');
        const btnC = rectInfo('.primary-verdict-card .btn-commerce');
        return {
          vw,
          scrollW: document.documentElement.scrollWidth,
          nav,
          brand,
          region,
          menu,
          toggleTop,
          verdict,
          btnC,
        };
      }, vp.w <= 768);

      assert.ok(check.scrollW <= check.vw + 1, `${vp.name}px ${slug} horizontal overflow: ${check.scrollW} > ${check.vw}`);
      if (check.region) {
        assert.ok(check.region.left >= 0 && check.region.right <= check.vw, `${vp.name}px ${slug} region select clipped: ${JSON.stringify(check.region)}`);
      }
      if (check.menu) {
        assert.ok(check.menu.left >= 0 && check.menu.right <= check.vw, `${vp.name}px ${slug} menu btn clipped: ${JSON.stringify(check.menu)}`);
        assert.ok(check.menu.w >= 44 && check.menu.h >= 44, `${vp.name}px ${slug} menu touch target < 44px: ${JSON.stringify(check.menu)}`);
        if (check.region) {
          assert.ok(check.region.right <= check.menu.left, `${vp.name}px ${slug} region overlaps menu btn!`);
        }
        if (check.brand) {
          assert.ok(check.brand.right <= check.region.left, `${vp.name}px ${slug} brand overlaps region select!`);
        }
      }
      geoReport.push({ vp: vp.name, page: slug, menu: check.menu, region: check.region, toggleTop: check.toggleTop?.top, verdictTop: check.verdict?.top, verdictBottom: check.verdict?.bottom });

      if (vp.w === 390 && slug === 'home') {
        await vpage.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-390.png'), fullPage: true });
        // Test mobile hamburger menu -> 收藏与最近 -> back to home
        await vpage.locator('button.nav-menu-btn').click();
        await vpage.waitForSelector('#mobile-nav-drawer');
        await vpage.locator('#mobile-nav-drawer').getByRole('link', { name: /收藏与最近/ }).click();
        await vpage.waitForURL('**/saved/');
        await vpage.locator('button.nav-menu-btn').click();
        await vpage.locator('#mobile-nav-drawer').getByRole('link', { name: '首页' }).click();
        await vpage.waitForURL(`${BASE_URL}/`);
      }

      if (vp.w === 390 && slug === 're4') {
        // Above-the-fold assertion: ownership chips AND verdict price visible on 390×844!
        assert.ok(check.toggleTop && check.toggleTop.top < 250, `390px ownership toggle too low: ${JSON.stringify(check.toggleTop)}`);
        assert.ok(check.verdict && check.verdict.top < 600, `390px verdict card too low: ${JSON.stringify(check.verdict)}`);
        await vpage.screenshot({ path: path.join(SCREENSHOT_DIR, 're4-390.png'), fullPage: false });
        // Gold + playable free claim screenshot
        await vpage.getByRole('button', { name: '有黄金版' }).click();
        await vpage.getByRole('button', { name: '全部可玩内容' }).click();
        await vpage.waitForTimeout(100);
        await vpage.screenshot({ path: path.join(SCREENSHOT_DIR, 're4-gold-playable-390.png'), fullPage: false });
      }
    }
    await vctx.close();
  }

  console.log('GEO_REPORT:', JSON.stringify(geoReport));
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
  console.log('V11_E2E_ALL_PASSED: Metro season-pass expansion, RE4 free-claim, button white text, 8 viewports zero clipping OK.');
} finally {
  await browser.close();
}
