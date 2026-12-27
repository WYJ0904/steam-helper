// Standalone local offline E2E verification script (mobile 390 + desktop 1440).
// Reuses playwright-core & Chromium path from qa/e2e.v131.mjs (env overrides allowed).
// STRICT SAFETY:
//   - Only connects to 127.0.0.1 local Vite (default http://127.0.0.1:5173)
//   - Aborts ALL non-local network requests via Playwright route interception
//   - Never mocks/fakes API responses
//   - Never clicks Steam purchase/external links
//   - Uses fresh browser contexts per viewport (zero persisted user data)
//
// Usage:
//   QA_BASE_URL=http://127.0.0.1:5173 node qa/e2e.local.mjs
// Optional env overrides:
//   PW_MODULE=/path/to/playwright-core/index.mjs
//   PW_EXECUTABLE_PATH=/path/to/chrome-headless-shell.exe
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PW_MODULE =
  process.env.PW_MODULE ||
  './node_modules/playwright-core/index.mjs';
const EXEC_PATH =
  process.env.PW_EXECUTABLE_PATH ||
  process.env.CHROME_EXE;
const BASE_URL_RAW = process.env.QA_BASE_URL || 'http://127.0.0.1:5173';

const parsedBase = new URL(BASE_URL_RAW);
if (parsedBase.protocol !== 'http:' || parsedBase.hostname !== '127.0.0.1') {
  console.error(
    `[e2e.local] Refusing non-local QA_BASE_URL "${BASE_URL_RAW}". Only http://127.0.0.1:<port> is allowed.`,
  );
  process.exit(1);
}
const LOCAL_ORIGIN = parsedBase.origin;

const { chromium } = require(PW_MODULE);

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'mobile-390', width: 390, height: 844 },
];

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

async function assertNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.innerWidth + 1,
    `Horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth}) at ${label}`,
  );
}

async function assertReachable(locator, label) {
  await locator.scrollIntoViewIfNeeded();
  const visible = await locator.isVisible();
  assert.equal(visible, true, `Element not visible: ${label}`);
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `Element has zero bounding box: ${label}`);
}

async function runViewport(browser, vp) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const pageErrors = [];
  const consoleErrors = [];
  const blockedExternal = [];

  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith('data:') || reqUrl.startsWith('about:') || reqUrl.startsWith('blob:')) {
      await route.continue();
      return;
    }
    let parsed;
    try {
      parsed = new URL(reqUrl);
    } catch {
      blockedExternal.push(reqUrl);
      await route.abort();
      return;
    }
    if (parsed.origin === LOCAL_ORIGIN) {
      // Pass through local Vite assets/routes untouched; NEVER mock or fake responses!
      await route.continue();
      return;
    }
    blockedExternal.push(reqUrl);
    await route.abort();
  });

  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const locUrl = msg.location()?.url || '';
    // Distinguish intentional offline route-aborts / plain-Vite /api/* 404s from real app errors
    if (locUrl && !locUrl.startsWith(LOCAL_ORIGIN) && text.includes('ERR_FAILED')) return;
    if (locUrl.startsWith(`${LOCAL_ORIGIN}/api/`) && text.includes('404')) return;
    if (!locUrl && text.includes('ERR_FAILED') && blockedExternal.length > 0) return;
    consoleErrors.push(locUrl ? `${text} (${locUrl})` : text);
  });

  try {
    // 1) Home page
    await page.goto(`${LOCAL_ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#hero-heading', { timeout: 15000 });
    await assertNoOverflow(page, `${vp.name}:home`);

    const searchInput = page.locator('input[role="combobox"]');
    const searchSubmit = page.locator('button.hero-search-submit');
    await assertReachable(searchInput, `${vp.name}:search-input`);
    await assertReachable(searchSubmit, `${vp.name}:search-submit`);

    // 2) Chinese curated search (punctuation/space tolerant query)
    await searchInput.click();
    await searchInput.fill('生化危机 4');
    const re4Option = page.locator('li[role="option"]', { hasText: '生化危机4 重制版' }).first();
    await re4Option.waitFor({ state: 'visible', timeout: 10000 });
    await re4Option.click();

    // 3) Curated game page loaded
    await page.waitForSelector('#game-title', { timeout: 15000 });
    const titleText = clean(await page.textContent('#game-title'));
    assert.ok(titleText.includes('生化危机4 重制版'), `Unexpected game title at ${vp.name}: ${titleText}`);
    await assertNoOverflow(page, `${vp.name}:game-initial`);

    const presetGroup = page.locator('[aria-label="选择已拥有版本"]');
    const goalGroup = page.locator('[aria-label="选择目标范围"]');
    const verdict = page.locator('.primary-verdict-card');
    await assertReachable(presetGroup, `${vp.name}:preset-group`);
    await assertReachable(goalGroup, `${vp.name}:goal-group`);
    await assertReachable(verdict, `${vp.name}:verdict`);

    const presetLabels = (await presetGroup.locator('button.filter-pill').allTextContents()).map(clean);
    const unownedBtn = presetGroup.locator('button', { hasText: '未购买' }).first();
    const baseLabel = presetLabels.find((l) => /标准版|完整本体|本体/.test(l));
    assert.ok(baseLabel, `Base edition preset missing at ${vp.name}; got ${JSON.stringify(presetLabels)}`);
    const baseBtn = presetGroup.locator('button', { hasText: baseLabel }).first();
    const storyBtn = goalGroup.locator('button', { hasText: '完整剧情' }).first();
    const playableBtn = goalGroup.locator('button', { hasText: '全部可玩内容' }).first();

    await assertReachable(unownedBtn, `${vp.name}:btn-unowned`);
    await assertReachable(baseBtn, `${vp.name}:btn-base`);
    await assertReachable(storyBtn, `${vp.name}:btn-story`);
    await assertReachable(playableBtn, `${vp.name}:btn-playable`);

    // 4) Unowned + Story -> ¥74.40 (Gold Edition)
    await unownedBtn.click();
    await storyBtn.click();
    const unownedStory = clean(await verdict.textContent());
    assert.ok(unownedStory.includes('74.40'), `Expected 74.40 for unowned+story at ${vp.name}, got: ${unownedStory}`);
    // Verify purchase link is visible & targets Steam, WITHOUT clicking it
    const actionLink = verdict.locator('a.btn-commerce, a.btn-primary').first();
    await assertReachable(actionLink, `${vp.name}:verdict-action-link`);
    const href = await actionLink.getAttribute('href');
    if (href && href.startsWith('http')) {
      assert.ok(href.startsWith('https://store.steampowered.com/'), `Unexpected external action href: ${href}`);
    }

    // 5) Unowned + Playable
    await playableBtn.click();
    const unownedPlayable = clean(await verdict.textContent());
    assert.ok(unownedPlayable.includes('¥') && !unownedPlayable.includes('NaN'), `Invalid unowned+playable verdict at ${vp.name}: ${unownedPlayable}`);

    // 6) Owned Base + Story -> ¥50.00 (Separate Ways)
    await baseBtn.click();
    await storyBtn.click();
    const baseStory = clean(await verdict.textContent());
    assert.ok(baseStory.includes('50.00'), `Expected 50.00 for base+story at ${vp.name}, got: ${baseStory}`);

    // 7) Owned Base + Playable -> ¥74.40 + free Mercenaries
    await playableBtn.click();
    const basePlayable = clean(await verdict.textContent());
    assert.ok(basePlayable.includes('74.40'), `Expected 74.40 for base+playable at ${vp.name}, got: ${basePlayable}`);
    assert.ok(basePlayable.includes('免费'), `Expected free item mention for base+playable at ${vp.name}, got: ${basePlayable}`);

    // 8) Verify zero horizontal overflow after state switches
    await assertNoOverflow(page, `${vp.name}:game-after-switches`);

    assert.equal(pageErrors.length, 0, `pageerrors at ${vp.name}: ${pageErrors.join(' | ')}`);
    assert.equal(consoleErrors.length, 0, `unexpected console.error at ${vp.name}: ${consoleErrors.join(' | ')}`);

    return {
      viewport: vp.name,
      status: 'pass',
      presetLabels,
      scenarios: {
        unowned_story: unownedStory,
        unowned_playable: unownedPlayable,
        base_story: baseStory,
        base_playable: basePlayable,
      },
      blockedExternalCount: blockedExternal.length,
    };
  } finally {
    await context.close();
  }
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: EXEC_PATH,
  });
  try {
    const results = [];
    for (const vp of VIEWPORTS) {
      results.push(await runViewport(browser, vp));
    }
    process.stdout.write(JSON.stringify({ ok: true, baseUrl: LOCAL_ORIGIN, results }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('[e2e.local] FAILED:', err);
  process.exit(1);
});
