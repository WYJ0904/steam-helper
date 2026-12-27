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

async function waitForNoOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, `Horizontal overflow detected at ${label}`);
}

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
      const text = msg.text();
      if (!text.includes('404 (Not Found)')) errors.push(`console.error: ${text}`);
    }
  });

  try {
    // 1) HITMAN World of Assassination (1659040) @ 1440x900
    console.log('[E2E V1.3] Loading HITMAN WoA (1659040) at 1440x900...');
    await page.goto(`${BASE_URL}/game/1659040/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#game-title', { timeout: 30000 });
    const hitmanTitle = await page.textContent('#game-title');
    assert.ok(hitmanTitle?.includes('HITMAN'), `Expected HITMAN title, got ${hitmanTitle}`);

    // Wait for automatic sequential DLC batch loading to finish (up to 45s)
    await page.waitForFunction(
      () => {
        const banner = document.querySelector('.trial-banner')?.textContent || '';
        return banner.includes('已加载全部') && !banner.includes('正在补全 DLC');
      },
      { timeout: 45000 },
    );

    const hitmanBanner = await page.textContent('.trial-banner');
    console.log('[E2E V1.3] HITMAN banner:', hitmanBanner?.trim());
    // Strict BUG-04 assertion (no || weakening): HITMAN includes provisional patches -> MUST flag 数据不完整
    assert.ok(
      hitmanBanner?.includes('数据不完整'),
      `Expected strict partial-trust banner (数据不完整) on HITMAN: ${hitmanBanner}`,
    );
    assert.ok(hitmanBanner?.includes('已排除免费试玩版'), 'Missing demo exclusion notice');
    assert.ok(hitmanBanner?.includes('已加载全部'), 'DLC batch loading did not finish');

    // Verify no Part One mispricing on full base story goal
    const verdictTextInitial = await page.textContent('.primary-verdict-card');
    assert.ok(verdictTextInitial?.includes('95.20'), `Expected Full Base ¥95.20, got: ${verdictTextInitial}`);
    assert.ok(!verdictTextInitial?.includes('10.80'), 'Part One ¥10.80 MUST NOT be recommended as Full Base!');

    // Verify clicking Part One preset does NOT satisfy Full Base!
    const partOneBtn = page.locator('button.filter-pill', { hasText: '部分章节' }).first();
    assert.equal(await partOneBtn.count(), 1, 'Expected Part One partial-edition preset chip');
    await partOneBtn.click();
    await page.waitForTimeout(200);
    const verdictAfterPartOne = await page.textContent('.primary-verdict-card');
    assert.ok(
      verdictAfterPartOne?.includes('88.40') && verdictAfterPartOne?.includes('Upgrade Pack'),
      `Owning Part One must recommend Upgrade Pack sub/1230412 ¥88.40 (saving ¥6.80 vs Full Base ¥95.20)! Got: ${verdictAfterPartOne}`,
    );
    // Honesty check (BUG-04): while sub/1230412 remains provisional (humanVerified=false), MUST NOT claim 已核实方案中最低!
    assert.ok(
      !verdictAfterPartOne?.includes('已核实方案中最低'),
      `HITMAN Part One upgrade verdict must not claim 已核实方案中最低 while patch is provisional! Got: ${verdictAfterPartOne}`,
    );
    assert.ok(
      verdictAfterPartOne?.includes('非确定最低价') || verdictAfterPartOne?.includes('未核实'),
      `HITMAN Part One upgrade verdict must show verification caveat! Got: ${verdictAfterPartOne}`,
    );

    // Verify Demo is NOT in preset chips
    const demoChips = await page.locator('button.filter-pill', { hasText: /Demo|试玩/i }).count();
    assert.equal(demoChips, 0, 'Demo must never appear as an edition preset');

    // Verify Deluxe Pack bundle/30335 and batch-loaded DLC names are real (no "DLC 123456" / "Steam 商品")
    const fullText = await page.textContent('main');
    assert.ok(!/Steam 商品 \d+/.test(fullText || ''), 'Found unresolved Steam 商品 <id> placeholder in HITMAN');
    assert.ok(!/\bDLC \d{6,}\b/.test(fullText || ''), 'Found unresolved DLC <id> placeholder in HITMAN');

    // Reset back to 未购买 for clean screenshot
    await page.locator('button.filter-pill', { hasText: '未购买' }).first().click();
    await page.waitForTimeout(250);
    await waitForNoOverflow(page, 'HITMAN 1440');
    await page.screenshot({ path: path.join(SHOT_DIR, 'hitman-1440.png'), fullPage: false });

    // Mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await waitForNoOverflow(page, 'HITMAN 390');
    await page.screenshot({ path: path.join(SHOT_DIR, 'hitman-390.png'), fullPage: false });

    // 2) Borderlands 3 (397540) @ 1440x900
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log('[E2E V1.3] Loading Borderlands 3 (397540) at 1440x900...');
    await page.goto(`${BASE_URL}/game/397540/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#game-title', { timeout: 30000 });
    await page.waitForSelector('.primary-verdict-card', { timeout: 15000 });
    const bl3Title = await page.textContent('#game-title');
    assert.ok(bl3Title?.includes('无主之地3') || bl3Title?.includes('Borderlands 3'), `Unexpected BL3 title: ${bl3Title}`);

    // Switch goal to 全部可玩内容: the exact solver discovers the REAL live optimum:
    // bundle/94516 (25-item BL3 Ultimate bundle, ¥67.83) BEATS Super Deluxe (¥50.85) + Season Pass 2 (¥59.40) = ¥110.25 (saves ¥42.42)!
    await page.locator('button.filter-pill', { hasText: '全部可玩内容' }).first().click();
    await page.waitForTimeout(250);
    const bl3Verdict = await page.textContent('.primary-verdict-card');
    console.log('[E2E V1.3] BL3 playable verdict:', bl3Verdict?.replace(/\s+/g, ' ').trim());
    assert.ok(bl3Verdict?.includes('67.83'), `Expected live optimal ¥67.83 bundle/94516, got: ${bl3Verdict}`);
    assert.ok(bl3Verdict?.includes('无主之地3：终极版'), `Expected true identity 无主之地3：终极版, got: ${bl3Verdict}`);
    assert.ok(bl3Verdict?.includes('· 25 项）'), `Expected exact disambiguated 25-item bundle format (· 25 项）), got: ${bl3Verdict}`);
    assert.ok(bl3Verdict?.includes('估算'), `Expected personalized estimate label (估算) on CTS bundle/94516, got: ${bl3Verdict}`);
    assert.ok(bl3Verdict?.includes('42.42'), `Expected ¥42.42 savings vs Super Deluxe + SP2, got: ${bl3Verdict}`);

    // Verify duplicate Pandora's Box bundle titles are strictly disambiguated with exact parenthesized item-count formats
    const bl3Html = await page.textContent('main');
    assert.ok(
      bl3Html?.includes('无主之地3：终极版（Steam 标题：无主之地：潘多拉魔盒典藏版 · 25 项）') &&
        bl3Html?.includes('无主之地：潘多拉魔盒典藏版（56 项）'),
      'Duplicate Pandora Box bundle titles must match exact disambiguated parenthesized item-count formats',
    );
    // Verify Super Deluxe Edition preset exists cleanly
    const sdePreset = await page.locator('button.filter-pill', { hasText: '超级豪华版' }).count();
    assert.equal(sdePreset, 1, 'Expected Super Deluxe Edition preset chip');
    // Verify large cross-game list is collapsed inside <details>
    assert.ok(bl3Html?.includes('默认折叠'), 'Large cross-game list should be collapsed by default');

    await waitForNoOverflow(page, 'BL3 1440');
    await page.screenshot({ path: path.join(SHOT_DIR, 'bl3-1440.png'), fullPage: false });

    assert.equal(errors.length, 0, `Browser errors detected:\n${errors.join('\n')}`);
    console.log('[E2E V1.3] ALL PASSED!');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('[E2E V1.3] FAILED:', err);
  process.exit(1);
});
