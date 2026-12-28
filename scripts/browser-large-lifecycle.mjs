// Regression proof for favorite re-entry, shared previews, conditional
// purchases and the isolation of local checkout prices. Chromium only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { read } from './large-store-cases.mjs';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const folder = path.join(process.env.SCREENSHOT_DIR, 'lifecycle');
fs.mkdirSync(folder, { recursive: true });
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
const results = [],
  errors = [];
const game = (id) => read('game-' + id);
const plans = read('plans').results;
const gold = game(1938090).storeScope.titles.find((g) => g.appId === 4435490);
const price = (g, id) => g.offers.find((o) => o.id === id).prices.CN.priceMinor;
const context = await browser.newContext({
  viewport: { width: 1240, height: 870 },
  locale: 'zh-CN',
  reducedMotion: 'reduce',
});
const p = await context.newPage();
p.setDefaultTimeout(45000);
const root = p.locator('.primary-verdict-card');
const hero = (id) => p.locator('aside[data-game="' + id + '"]').waitFor();
const target = async (id) => p.locator('button[data-goal="' + id + '"]').click();
const preset = async (id) => p.locator('button[data-preset="' + id + '"]').click();
const reset = async () => p.locator('[aria-label="选择已拥有版本"] button').first().click();
const shot = async (name) => p.locator('.game-hero-band').screenshot({ path: path.join(folder, name + '.png') });
const readPrice = async () => {
  const text = await root.locator('.verdict-total').innerText();
  if (text === '免费') return 0;
  assert.match(text, /¥/);
  return Number(text.replace(/[,¥\s.]/g, ''));
};
const expect = async (label, total) => {
  const value = await readPrice();
  assert.equal(value, total, label);
  results.push({ label, total: value });
};
const route = async (id) => {
  await p.goto(base + '/game/' + id + '/', { waitUntil: 'domcontentloaded' });
  await hero(id);
};
const choose = async (id) => {
  await p.goto(base + '/game/1938090/', { waitUntil: 'domcontentloaded' });
  await p
    .locator('[data-work="' + id + '"] a')
    .first()
    .click();
  await hero(id);
};
const expand = async () => {
  const b = p.locator('#store-catalog button[aria-expanded="false"]');
  if (await b.count()) await b.first().click();
};
const check = (id) => p.locator('[data-dlc="' + id + '"] input');
const chooseSet = (id) => p.locator('[data-product="' + id + '"] button').click();
p.on('pageerror', (e) => errors.push(e.message.slice(0, 110)));
try {
  await choose(4384550);
  await target('all_dlc');
  const full = plans
    .find((row) => row.appId === 4384550)
    .scenarios.find((s) => s.label === 'none' && s.goal === 'all_dlc').total;
  await expect('standalone prior to favorite', full);
  await p.getByRole('button', { name: /☆ 收藏/ }).click();
  await p.getByRole('button', { name: /★ 已收藏/ }).waitFor();
  await p.goto(base + '/saved/', { waitUntil: 'domcontentloaded' });
  await p.locator('.game-tile').filter({ hasText: '黑色行动 6' }).first().click();
  await hero(4384550);
  await expect('standalone after favorite reload', full);
  assert.equal(await p.locator('[data-dlc]').count(), 3);
  await shot('standalone');
  await choose(4435490);
  await preset('sub/1743482');
  await chooseSet('sub/1641553');
  await expect('upgrade', price(gold, 'sub/1743485'));
  // Clipboard is isolated to this disposable test context.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const share = async (withOwned) => {
    if (withOwned)
      await p.locator('label').filter({ hasText: '分享链接时带上我的已购清单' }).locator('input').check();
    await p.getByRole('button', { name: '分享链接', exact: true }).click();
    await p.getByText(withOwned ? '已复制含已购链接' : '已复制分享链接', { exact: true }).waitFor();
    const link = new URL(await p.evaluate(() => navigator.clipboard.readText()));
    assert.equal(link.origin, base);
    assert.equal(link.searchParams.get('launcher'), '1938090');
    assert.equal(link.searchParams.has('owned'), withOwned);
    assert(link.searchParams.get('target').split(',').includes('scope/4435490/edition/1641553'));
    return link.href;
  };
  const publicUrl = await share(false);
  const withOwned = await share(true);
  await p.goto(publicUrl, { waitUntil: 'domcontentloaded' });
  await hero(4435490);
  await expect('share has no private ownership', price(gold, 'sub/1641553'));
  await shot('public-preview');
  await p.getByRole('button', { name: '退出试算' }).click();
  await p.waitForFunction(() => !document.querySelector('main .trial-banner'));
  await hero(4435490);
  await expect('local record preserved', price(gold, 'sub/1743485'));
  await p.goto(withOwned, { waitUntil: 'domcontentloaded' });
  await hero(4435490);
  await expect('explicit shared ownership', price(gold, 'sub/1743485'));
  await route(227300);
  const collection = game(227300).offers.find((x) => x.id === 'bundle/58354');
  const parts = collection.prices.CN.completeItems;
  const last = parts.find((x) => x.entitlementIds.includes('app/2579670'));
  await preset('sub/19007');
  await expand();
  for (const grant of collection.grants) {
    if (!['app/2579670', 'app/227300'].includes(grant.entitlementId))
      await check(grant.entitlementId.slice(4)).check();
  }
  await chooseSet(collection.id);
  await expect('single missing line', last.priceMinor);
  await p.locator('.plan-card.is-primary').getByRole('button', { name: '改填本地报价' }).first().click();
  await p
    .getByRole('dialog')
    .locator('input')
    .fill((last.priceMinor / 100).toFixed(2));
  await p.getByRole('button', { name: '保存并重算' }).click();
  assert.match(await root.innerText(), /手动报价/);
  await reset();
  await expect('old partial quote removed on reset', collection.prices.CN.priceMinor);
  assert.doesNotMatch(await root.innerText(), /手动报价/);
  await shot('fresh-bundle');
  await route(1465360);
  await preset('sub/515992');
  await preset('sub/575627');
  await preset('sub/575628');
  const both = plans.find((x) => x.appId === 1465360);
  await target('all_dlc');
  for (const pass of ['sub/575627', 'sub/575628'])
    assert.equal(await p.locator('[data-preset="' + pass + '"]').getAttribute('aria-pressed'), 'true');
  await expand();
  const passes = game(1465360).offers.filter((o) => ['sub/575627', 'sub/575628'].includes(o.id));
  for (const pass of passes)
    for (const grant of pass.grants) assert(await check(grant.entitlementId.slice(4)).isChecked());
  await shot('first-and-second-year');
  await reset();
  await preset(both.basic);
  const primary = game(1465360)
    .offers.filter((o) => o.isEditionPreset && o.editionTier === 'expansion')
    .slice(0, 2);
  for (const pass of primary) await preset(pass.id);
  await expect('two verified passes', both.scenarios.find((s) => s.label === 'two-passes').total);
  await route(381210);
  await preset('sub/71374');
  await expand();
  for (const id of [661770, 509060, 573940]) {
    assert(await check(id).isChecked());
    assert(await check(id).isDisabled());
  }
  await reset();
  for (const [id, appId] of [
    [381210, 492140],
    [218620, 2353511],
  ]) {
    if (id === 218620) await route(id);
    // Start from the base-only option for every work. The generic custom button
    // seeds every story chapter, which can be a multi-item selection.
    await chooseSet(plans.find((row) => row.appId === id).basic);
    assert.equal(await p.locator('button[data-goal=custom]').getAttribute('aria-pressed'), 'true');
    const panel = p
      .locator('details')
      .filter({ has: p.locator('summary').filter({ hasText: '自选目标内容' }) })
      .last();
    assert(await panel.evaluate((el) => el.open), 'custom choices expand when selected');
    const checked = panel.locator('input:checked');
    assert.equal(await checked.count(), 1);
    await checked.first().uncheck();
    const item = game(id).entitlements.find((x) => x.appId === appId);
    await panel.locator('label').filter({ hasText: item.nameZh }).locator('input').check();
    await expect(
      'standalone soundtrack ' + appId,
      plans.find((x) => x.appId === id).scenarios.find((s) => s.label === 'soundtrack-only').total,
    );
    assert.equal(
      await p.locator('[data-step]').locator('a.btn-commerce').first().getAttribute('href'),
      game(id).offers.find((x) => x.grants.length === 1 && x.grants[0].entitlementId === item.id).storeUrl,
    );
    await shot('soundtrack-' + id);
  }
  assert.deepEqual(errors, []);
  console.log('Lifecycle PASS', results);
} catch (e) {
  await p.screenshot({ path: path.join(folder, 'failure.png') });
  throw e;
} finally {
  fs.writeFileSync(path.join(folder, 'checks.json'), JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
