// Verify light and dark controls, selected state and the separate store action.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const shots = path.join(process.env.SCREENSHOT_DIR, 'controls');
fs.mkdirSync(shots, { recursive: true });
const { chromium } = await import(
  pathToFileURL(
    process.env.PLAYWRIGHT_CORE ||
      path.resolve('node_modules/playwright-core/index.mjs'),
  )
);
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_EXE,
  ...(process.env.PW_PROXY ? { proxy: { server: process.env.PW_PROXY, bypass: 'localhost,127.0.0.1' } } : {}),
});
const observations = [];
const white = 'rgb(255, 255, 255)',
  gray = 'rgb(230, 230, 230)',
  orange = 'rgb(213, 59, 0)';
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 500 ? 960 : 844 },
      isMobile: width < 500,
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(48000);
    const inspect = async (selector, fill) => {
      const node = page.locator(selector).first();
      await node.waitFor();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(180);
      const view = await node.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          bg: s.backgroundColor,
          color: s.color,
          h: el.getBoundingClientRect().height,
          border: s.borderColor,
          outline: s.outlineWidth,
          scroll: document.documentElement.scrollWidth - innerWidth,
        };
      });
      observations.push({ width, selector, view });
      assert.equal(view.bg, fill, selector);
      if (fill === orange) assert.equal(view.color, white);
      else assert.equal(view.color, 'rgb(0, 0, 0)');
      assert(view.h >= 44);
      assert(view.scroll <= 1);
      return view;
    };
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await inspect('.hero-search-submit', gray);
    if (width < 500) await inspect('.nav-menu-btn', white);
    await page.locator('input[role=combobox]').fill('zz-no-such-steam-title-874214568');
    await page.getByRole('link', { name: '去 Steam 搜索' }).waitFor();
    assert.match(await page.locator('ul[role=listbox]').innerText(), /暂未搜到/);
    await page.goto(base + '/game/1938090/', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-work="4435490"] a').first().click();
    await inspect('.game-topbar .btn-secondary-dark', white);
    const selected = await inspect('.hero-toggle-block .filter-pill[aria-pressed=true]', white);
    const inactive = await inspect('.hero-toggle-block .filter-pill[aria-pressed=false]', white);
    assert(selected.border !== inactive.border || selected.outline !== inactive.outline, 'choice boundary');
    await inspect('.primary-verdict-card a.btn-commerce', orange);
    await inspect('#store-catalog button.btn', gray);
    await inspect('.band-light .filter-pill', gray);
    await page.locator('.game-hero-band').screenshot({ path: path.join(shots, 'dark-' + width + '.png') });
    await page.locator('#store-catalog').evaluate((x) => x.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(shots, 'light-' + width + '.png') });
    await page.locator('button[data-goal=all_dlc]').click();
    await inspect('.primary-verdict-card .btn-primary', white);
    await inspect('.plan-card.is-primary a.btn-commerce', orange);
    await inspect('.plan-card.is-primary button.btn-secondary-light', gray);
    await page.close();
  }
} finally {
  await browser.close();
  fs.writeFileSync(path.join(shots, 'checks.json'), JSON.stringify(observations, null, 2));
}
console.log('Control styles verified', observations.length);
