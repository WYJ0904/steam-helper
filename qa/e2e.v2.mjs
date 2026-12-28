import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const shots = process.env.SCREENSHOT_DIR;
const pw =
  process.env.PLAYWRIGHT_CORE ||
  path.resolve('node_modules/playwright-core/index.mjs');
const { chromium } = await import(pathToFileURL(pw));
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_EXE,
  ...(process.env.PW_PROXY ? { proxy: { server: process.env.PW_PROXY, bypass: 'localhost,127.0.0.1' } } : {}),
});
const errors = [];
if (shots) fs.mkdirSync(shots, { recursive: true });
const log = (page) => {
  page.on('response', (res) => {
    const {hostname,pathname} = new URL(res.url());
    if (!res.ok() && res.status() >= 400) errors.push(res.status() + ' ' + hostname + pathname);
  });
  page.on('requestfailed', (req) => {
    const {hostname, pathname} = new URL(req.url());
    console.log('REQUEST_FAILURE', req.failure()?.errorText, hostname + pathname);
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) errors.push(m.text().slice(0, 200));
  });
};
const shot = async (page, name) => {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    innerWidth,
    !!document.querySelector('vite-error-overlay'),
  ]);
  assert(metrics[0] <= metrics[1] + 1, name + JSON.stringify(metrics));
  assert(!metrics[2]);
  if (shots) await page.screenshot({ path: path.join(shots, name + '.png') });
};
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  log(page);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#hero-heading').waitFor();
  assert.match(await page.title(), /Steam/);
  const search = page.locator('input[role="combobox"]');
  await search.fill('文明７');
  await page.locator('.search-option').filter({ hasText: '1295660' }).first().waitFor();
  await search.fill('惡靈古堡４');
  await page.locator('.search-option').filter({ hasText: '2050650' }).first().waitFor();
  await shot(page, 'search');
  await search.press('Enter');
  await page.waitForURL('**/game/2050650/');
  const card = page.locator('.primary-verdict-card');
  await card.filter({ hasText: '74.40' }).waitFor();
  await page
    .locator('[aria-label="选择已拥有版本"] button')
    .filter({ hasText: /有标准版/ })
    .first()
    .click();
  await card.filter({ hasText: '50.00' }).waitFor();
  const link = card.locator('a.btn-commerce').first();
  const href = new URL(await link.getAttribute('href'));
  assert.equal(href.hostname, 'store.steampowered.com');
  assert.equal(href.protocol, 'https:');
  assert.match(href.pathname, /\/(app|sub)\/(2109300|931349|2050650)\//);
  await page
    .locator('.game-hero-thumb img')
    .first()
    .evaluate((img) => img.decode().catch(() => {}));
  await shot(page, 'owned');
  const region = page.locator('.region-select');
  const changed = page.waitForResponse((r) => r.url().includes('/api/games/2050650?region=JP'), {
    timeout: 12000,
  });
  await region.selectOption('JP');
  const japanese = await (await changed).json();
  assert.equal(japanese.game.offers.find((o) => o.id === 'sub/794605').prices.JP.currency, 'JPY');
  await page.locator('.compare-table:visible').filter({ hasText: /997/ }).first().waitFor();
  await card.filter({ hasText: /1,?000/ }).waitFor();
  await region.selectOption('US');
  await region.selectOption('CN');
  await card.filter({ hasText: '50.00' }).waitFor();
  await page.waitForTimeout(700);
  assert.match(await card.innerText(), /50\.00/);
  await page.goto(base + '/game/397540/', { waitUntil: 'domcontentloaded' });
  await card.filter({ hasText: '67.83' }).waitFor();
  assert.match(await card.locator('.verdict-total').innerText(), /67\.83/);
  assert.match(await card.locator('.verdict-items').innerText(), /终极版/);
  assert.doesNotMatch(await card.locator('.verdict-items').innerText(), /50\.85/);
  await page.locator('[aria-label="选择目标范围"] button').filter({ hasText: '全部可玩内容' }).click();
  await card.filter({ hasText: '42.42' }).waitFor();
  await page.locator('[aria-label="选择目标范围"] button').filter({ hasText: '完整剧情' }).click();
  await page.locator('[aria-label="选择已拥有版本"] button').filter({ hasText: '有超级豪华版' }).click();
  await card.filter({ hasText: '30.29' }).waitFor();
  assert.match(await card.innerText(), /估算/);
  await page.locator('details.details-panel summary').filter({ hasText: '逐项勾选' }).click();
  const pass = page.locator('label.check-row').filter({ hasText: 'Season Pass 2' }).locator('input').first();
  await pass.check();
  await card.filter({ hasText: /已齐|无需再买/ }).waitFor();
  await page
    .getByRole('button', { name: /^☆.*收藏/ })
    .first()
    .click();
  await page.goto(base + '/saved/', { waitUntil: 'domcontentloaded' });
  await page.locator('.game-tile').filter({ hasText: '无主之地3' }).waitFor();
  const selected = page.locator('.check-list label').filter({ hasText: '无主之地3' }).first();
  await selected.locator('input').check();
  await page
    .locator('main')
    .getByText(/合计|还需支付/)
    .first()
    .waitFor();
  await page.goto(base + '/game/812140/', { waitUntil: 'domcontentloaded' });
  await card.locator('.verdict-total').filter({ hasText: '81.60' }).waitFor();
  await page.locator('[aria-label="选择已拥有版本"] button').filter({ hasText: '有标准版' }).first().click();
  await card.locator('.verdict-total').filter({ hasText: '39.60' }).waitFor();
  assert.equal(await card.locator('.verdict-item').count(), 1);
  await page.locator('[aria-label="选择已拥有版本"] button').filter({ hasText: '有黄金版' }).first().click();
  await card.filter({ hasText: /已齐|无需再买/ }).waitFor();
  await page.goto(base + '/game/2208920/', { waitUntil: 'domcontentloaded' });
  await card.locator('.verdict-total').filter({ hasText: '58.80' }).waitFor();
  await page.locator('[aria-label="选择已拥有版本"] button').filter({ hasText: '有完全版' }).first().click();
  await card.filter({ hasText: /已齐|无需再买/ }).waitFor();
  await page.goto(base + '/game/3159330/', { waitUntil: 'domcontentloaded' });
  await card.locator('.verdict-total').filter({ hasText: '182.90' }).waitFor();
  await page
    .locator('[aria-label="选择已拥有版本"] button')
    .filter({ hasText: /有标准版|有完整本体/ })
    .first()
    .click();
  await card.locator('.verdict-total').filter({ hasText: '63.70' }).waitFor();
  await page.goto(base + '/game/418370/', { waitUntil: 'domcontentloaded' });
  await card.locator('.verdict-total').filter({ hasText: '49.58' }).waitFor();
  assert.match(await card.locator('.verdict-items').innerText(), /Not A Hero/i);
  await page
    .locator('[aria-label="选择已拥有版本"] button')
    .filter({ hasText: /有标准版|有完整本体/ })
    .first()
    .click();
  await card.locator('.verdict-total').filter({ hasText: '24.79' }).waitFor();
  await page.goto(base + '/game/1245620/', { waitUntil: 'domcontentloaded' });
  await card.locator('.verdict-total').filter({ hasText: '391.70' }).waitFor();
  assert.doesNotMatch(await card.locator('.verdict-items').innerText(), /典藏包/);
  await page.goto(base + '/game/1091500/', { waitUntil: 'domcontentloaded' });
  await page.setViewportSize({ width: 390, height: 844 });
  await card.filter({ hasText: '164.50' }).waitFor();
  await page
    .locator('[aria-label="选择已拥有版本"] button')
    .filter({ hasText: /有标准版|有完整本体|有本体/ })
    .first()
    .click();
  await card.filter({ hasText: '89.40' }).waitFor();
  await page
    .locator('.compare-mobile:visible')
    .filter({ hasText: /不可购买/ })
    .waitFor();
  await shot(page, 'mobile');
  await page.goto(base + '/game/782330/', { waitUntil: 'domcontentloaded' });
  await card.filter({ hasText: '85.47' }).waitFor();
  await shot(page, 'doom');
  await page.setViewportSize({ width: 320, height: 740 });
  await shot(page, 'narrow');
  if (base.startsWith('http://127.0.0.1:')) {
    // Inject transport failures only. The recovery data comes from the actual preview Worker.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    const outage = '**/api/search?q=Borderlands*&region=CN';
    await page.route(
      outage,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ results: [], liveFailed: true }),
        }),
      { times: 1 },
    );
    await search.fill('Borderlands 3');
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.locator('.search-option').filter({ hasText: '397540' }).first().waitFor();
    await page.route(
      '**/api/games/1659040/dlcs?*',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ region: 'CN', appId: 1659040, dlcs: [] }),
        }),
      { times: 1 },
    );
    await page.goto(base + '/game/1659040/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '重试补全 DLC' }).waitFor();
    assert.match(await card.innerText(), /参考|待核/);
    await page.getByRole('button', { name: '重试补全 DLC' }).click();
    await page.locator('.trial-banner').filter({ hasText: '已加载全部' }).first().waitFor();
    assert.doesNotMatch(await card.locator('.verdict-items').innerText(), /10\.80/);
    await page.goto(base + '/bundle/32470/', { waitUntil: 'domcontentloaded' });
    await page
      .locator('main')
      .filter({ hasText: /必须一并购买/ })
      .waitFor();
    assert.match(await page.locator('main').innerText(), /164\.50/);
    await page.goto(base + '/bundle/31394/', { waitUntil: 'domcontentloaded' });
    await page.locator('main').filter({ hasText: '集齐一套' }).waitFor();
    assert.match(await page.locator('main').innerText(), /78\.38/);
    assert.match(await page.title(), /Resident Evil 4/);
    assert.doesNotMatch(await page.title(), /不存在|未收录/);
  }
  console.log({ base, title: await page.title(), errors, href: href.origin + href.pathname });
  assert.deepEqual(errors, []);
  console.log('V2_E2E_PASS');
} catch (err) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) console.log(page.url(), (await page.locator('main').innerText()).slice(0, 550), errors);
  throw err;
} finally {
  await browser.close();
}
