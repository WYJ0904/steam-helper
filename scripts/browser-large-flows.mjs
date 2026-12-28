// Real Store + Chromium acceptance. No mocked prices, no account or purchase action.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { read } from './large-store-cases.mjs';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const root =
  process.env.SCREENSHOT_DIR || path.join(process.env.USERPROFILE, 'Documents', 'Steam-V2.1-QA', 'preview');
const raw = path.join(root, 'responses');
fs.mkdirSync(raw, { recursive: true });

const { chromium } = await import(
  pathToFileURL(
    process.env.PLAYWRIGHT_CORE ||
      path.resolve('node_modules/playwright-core/index.mjs'),
  )
);
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROME_EXE,
  ...(process.env.PW_PROXY ? { proxy: { server: process.env.PW_PROXY, bypass: '127.0.0.1,localhost' } } : {}),
});
const amount = (t) => {
  if (t === '免费' || t === '免费领取') return 0;
  const text = t.trim().replace(/[\s,]/g, '');
  assert.match(text, /^¥\d+\.\d{2}$/, 'non-CNY / empty price ' + JSON.stringify(t));
  return Number(text.replace(/\D/g, ''));
};
const desktop = { width: 1440, height: 960 },
  mobile = { width: 390, height: 844 };
const folder = path.join(root, 'flows');
fs.mkdirSync(folder, { recursive: true });
const money = (t) => Number(t.replace(/[,¥\s.]/g, ''));
const joint = read('joint');
const partial = read('plans').results.find((g) => g.appId === 1962663);
const capture = [];
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(50000);
  const select = async (id) => {
    await page
      .locator('[data-work="' + id + '"] a')
      .first()
      .click();
    await page.locator('aside[data-game="' + id + '"]').waitFor();
  };
  const back = () => page.getByRole('button', { name: /切换作品/ }).click();
  const expectShared = async (flag) => {
    const label = flag ? 'partial' : 'none';
    const row = partial.scenarios.find((x) => x.goal === 'all_dlc' && x.label === label);
    await page.locator('button[data-goal=all_dlc]').click();
    assert.equal(await box.isChecked(), flag);
    assert.equal(money(await page.locator('.verdict-total').innerText()), row.total);
    assert.equal(await page.locator('[data-preset="app/free-1962663"]').getAttribute('aria-pressed'), 'false');
    await page.locator('.game-hero-band').screenshot({ path: path.join(folder, 'shared-' + label + '.png') });
    capture.push({ label, total: row.total });
  };
  await page.goto(base + '/game/1938090/', { waitUntil: 'domcontentloaded' });
  await select(4435490);
  const box = page.locator('[data-dlc="' + partial.partial.slice(4) + '"] input');
  await box.check();
  await back();
  await select(1962663);
  await expectShared(true);
  await page.locator('[data-dlc="' + partial.partial.slice(4) + '"] button').click();
  assert.equal(new URL(page.url()).pathname, '/game/4435490/');
  await box.uncheck();
  await back();
  await select(1962663);
  await expectShared(false);
  // Follow real Store links in separate pages. Never click any Store controls.
  if (process.env.CHECK_STORE_LINKS === '1') {
    await back();
    await select(4435490);
    for (const key of ['sub/1743482', 'sub/1641553', 'sub/1743485']) {
      await page.waitForTimeout(1800);
      const popup = page.waitForEvent('popup');
      await page
        .locator('[data-product="' + key + '"] a')
        .last()
        .click();
      const tab = await popup;
      await tab.waitForLoadState('domcontentloaded');
      const url = new URL(tab.url());
      assert.equal(url.hostname, 'store.steampowered.com');
      assert(url.pathname.includes(key + '/'), url.pathname);
      const title = await tab.title();
      const controls = await tab.locator('form[name="add_to_cart_' + key.split('/')[1] + '"]').count();
      assert(
        title.includes('使命召唤') || title.includes('Call of Duty') || controls > 0,
        'Store identity ' + key + ' ' + title,
      );
      assert.equal(controls, 1, 'wrong Steam product form ' + key);
      capture.push({ key, route: url.pathname, title, controls });
      await tab.close();
    }
  }
  console.log('Shared and Store', capture);
  await page.close();
  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 390, height: 844 },
  ]) {
    const p = await browser.newPage({
      viewport,
      isMobile: viewport.width < 500,
      hasTouch: viewport.width < 500,
      reducedMotion: 'reduce',
    });
    p.setDefaultTimeout(60000);
    for (const id of [227300, 270880]) {
      await p.goto(base + '/game/' + id + '/', { waitUntil: 'domcontentloaded' });
      await p.locator('aside[data-game="' + id + '"]').waitFor();
      const save = p.getByRole('button', { name: /☆ 收藏/ });
      await save.click();
      await p.getByRole('button', { name: /★ 已收藏/ }).waitFor();
    }
    await p.goto(base + '/saved/', { waitUntil: 'domcontentloaded' });
    const list = p.locator('.product-card').filter({ hasText: '勾选要合并计算的游戏' }).first();
    const ets = list.locator('label').filter({ hasText: 'Euro Truck Simulator 2' }).locator('input');
    const ats = list.locator('label').filter({ hasText: 'American Truck Simulator' }).locator('input');
    await ets.waitFor();
    await ats.waitFor();
    for (const existing of await list.locator('input[type=checkbox]').all())
      if (await existing.isChecked()) await existing.uncheck();
    assert.equal(await list.locator('input:checked').count(), 0);
    await ets.check();
    await ats.check();
    for (const goal of ['story', 'playable', 'all_dlc']) {
      const spec = joint.find((r) => r.goal === goal && !r.initial.length);
      const start = Date.now();
      for (const dropdown of await list.locator('select').all()) await dropdown.selectOption(goal);
      const price = p.locator('.display-md.price-num').first();
      assert.equal(money(await price.innerText()), spec.expected, 'joint ' + goal);
      const lines = await p
        .locator('.compare-table tbody tr')
        .evaluateAll((rows) =>
          rows.map((r) => [r.querySelector('a')?.href, r.querySelector('.price-num')?.innerText]),
        );
      assert.equal(lines.length, spec.lines.length);
      assert.equal(
        lines.reduce((sum, [, t]) => sum + money(t), 0),
        spec.expected,
      );
      for (const [i, line] of spec.lines.entries()) {
        const [href, val] = lines[i];
        const url = new URL(href);
        assert.equal(url.origin, 'https://store.steampowered.com');
        assert.equal(url.pathname, '/' + line.id.replace('app/free-', 'app/') + '/');
        assert.equal(money(val), line.amount);
      }
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      capture.push({ viewport, goal, lines: lines.length, cost: spec.expected, ms: Date.now() - start });
      await price.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await p.screenshot({ path: path.join(folder, 'cart-' + viewport.width + '-' + goal + '.png') });
    }
    await p.close();
  }
  console.log('Joint', capture.slice(-6));
} finally {
  fs.writeFileSync(path.join(folder, 'flow.json'), JSON.stringify(capture, null, 2));
  await browser.close();
}
