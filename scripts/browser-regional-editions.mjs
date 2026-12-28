// Keep one browser selection across seven market transitions. Check the
// actual public amount in the native currency, without converting via FX.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { read } from './large-store-cases.mjs';
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:8796';
const dir = path.join(process.env.SCREENSHOT_DIR, 'regions');
fs.mkdirSync(dir, { recursive: true });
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
const symbols = { CN: '¥', JP: '¥', US: '$', HK: 'HK$', GB: '£', TW: 'NT$', EU: '€' };
const display = (region, amount) =>
  symbols[region] + ' ' + (amount / 100).toFixed(['JP', 'TW'].includes(region) ? 0 : 2);
const logs = [],
  failures = [];
const regionCases = process.env.AUDIT_REGIONS?.split(',') ?? ['CN', 'US', 'JP', 'HK', 'TW', 'GB', 'EU'];
assert(regionCases[0] === 'CN');
const main = async (id, gameId) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(49000);
  const preset = (id) => page.locator('[data-preset="sub/' + id + '"]');
  const price = page.locator('.verdict-total');
  const none = page.locator('[aria-label="选择已拥有版本"] button').first();
  for (const [index, region] of regionCases.entries()) {
    try {
      const pathQuery = '/api/games/' + id + '?region=' + region;
      const observed = page.waitForResponse((r) => r.url() === base + pathQuery);
      if (index === 0) await page.goto(base + '/game/' + id + '/', { waitUntil: 'domcontentloaded' });
      else await page.locator('select.region-select').selectOption(region);
      const res = await observed;
      const body = await res.json();
      fs.writeFileSync(path.join(dir, region + '-' + id + '.json'), JSON.stringify(body));
      assert.equal(body.payload.region, region);
      if (index === 0 && id !== gameId)
        await page
          .locator('[data-work="' + gameId + '"] a')
          .first()
          .click();
      await page.locator('aside[data-game="' + gameId + '"]').waitFor();
      const data = read('market-' + region + '-' + gameId)[gameId].data;
      const sale = data.package_groups[0].subs.filter((s) => !s.option_text.includes('Commercial License'));
      const [standard, premium, upgrade] = sale;
      const total = (p) => display(region, p.price_in_cents_with_discount);
      if (index > 0) {
        assert.equal(
          await preset(premium.packageid).getAttribute('aria-pressed'),
          'true',
          'lost edition in ' + region,
        );
        assert.equal(await price.innerText(), display(region, 0));
      }
      await none.click();
      await page.locator('button[data-goal=story]').click();
      assert.equal(await price.innerText(), total(standard));
      for (const sku of sale.slice(0, id === gameId ? 2 : 3)) {
        const row = page.locator('[data-product="sub/' + sku.packageid + '"]');
        assert.equal(await row.locator('.price-num').first().innerText(), total(sku));
        const url = new URL(await row.locator('a').last().getAttribute('href'));
        assert.equal(url.searchParams.get('cc'), region === 'EU' ? 'de' : region.toLowerCase());
        assert.equal(url.pathname, '/sub/' + sku.packageid + '/');
      }
      await page.locator('[data-product="sub/' + premium.packageid + '"] button').click();
      if (id !== gameId) {
        assert.equal(await price.innerText(), total(premium));
        await preset(standard.packageid).click();
        assert.equal(await price.innerText(), total(upgrade));
        const pathUrl = new URL(await page.locator('.primary-verdict-card a.btn-commerce').getAttribute('href'));
        assert.equal(pathUrl.pathname, '/sub/' + upgrade.packageid + '/');
      }
      await page.locator('.game-hero-band').screenshot({ path: path.join(dir, region + '-' + gameId + '.png') });
      await preset(premium.packageid).click();
      assert.equal(await price.innerText(), display(region, 0));
      assert.equal(await preset(premium.packageid).getAttribute('aria-pressed'), 'true');
      const result = {
        region,
        id,
        gameId,
        base: total(standard),
        premium: total(premium),
        upgrade: upgrade ? total(upgrade) : null,
        cache: body.payload.cache,
        complete: !body.game.storeScope.retryAt,
      };
      logs.push(result);
      console.log('PASS', region, gameId, result.base, result.premium, result.upgrade, result.complete);
      assert.equal(result.complete, true, 'incomplete ' + gameId + ' ' + region);
    } catch (e) {
      console.error('FAIL', region, gameId, e.message.slice(0, 180));
      failures.push({ region, gameId, message: e.message.slice(0, 210) });
      await page.screenshot({ path: path.join(dir, region + '-' + gameId + '-fail.png') }).catch(() => {});
      break;
    }
    await page.waitForTimeout(1800);
  }
  await page.close();
};
try {
  await main(1938090, 4435490);
  await main(381210, 381210);
  assert.deepEqual(failures, []);
  assert.equal(logs.length, regionCases.length * 2);
} finally {
  fs.writeFileSync(path.join(dir, 'browser.json'), JSON.stringify({ logs, failures }, null, 2));
  await browser.close();
}
