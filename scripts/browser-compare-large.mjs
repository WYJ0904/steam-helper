// Exercise the actual comparison UI against same-origin Worker responses.
// Prices and membership for those responses are audited by verify-large-prices.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { roots } from './large-store-cases.mjs';

const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const shots = process.env.SCREENSHOT_DIR && path.join(process.env.SCREENSHOT_DIR, 'comparison');
const selected = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : roots;
assert(selected.length && selected.every((id) => roots.includes(id)), 'Expected real acceptance sample IDs');
const pw =
  process.env.PLAYWRIGHT_CORE ||
  path.resolve('node_modules/playwright-core/index.mjs');
const { chromium } = await import(pathToFileURL(pw));
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_EXE,
  ...(process.env.PW_PROXY ? { proxy: { server: process.env.PW_PROXY, bypass: '127.0.0.1,localhost' } } : {}),
});
if (shots) fs.mkdirSync(shots, { recursive: true });
const results = [];
const errors = [];

function membership(game, offer) {
  const rights = new Set(offer.grants.map((g) => g.entitlementId));
  for (const key of rights) {
    for (const child of game.entitlements.find((e) => e.id === key)?.includes ?? []) rights.add(child);
  }
  return rights;
}

async function check(id, mobile) {
  const mode = mobile ? 'mobile' : 'desktop';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  });
  const result = { id, mode };
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(id + ' ' + mode + ' ' + e.message));
  try {
    const response = page.waitForResponse((r) => r.url() === base + '/api/games/' + id + '?region=CN', {
      timeout: 48000,
    });
    await page.goto(base + '/game/' + id + '/', { waitUntil: 'domcontentloaded' });
    const { game: root } = await (await response).json();
    assert.equal(root.appId, id);
    assert(root.storeScope.verifiedIds.length >= 15 && !root.storeScope.retryAt);
    const game =
      root.storeScope.titles?.find((t) => t.offers.filter((o) => o.isEditionPreset).length >= 2) ?? root;
    if (game !== root)
      await page
        .locator('[data-work="' + game.appId + '"] a')
        .first()
        .click();
    await page.locator('aside[data-game="' + game.appId + '"]').waitFor();
    result.work = game.appId;
    const presets = game.offers.filter((o) => o.isEditionPreset);
    result.editions = presets.length;
    assert(presets.length >= 2, 'No pair of real products to compare');
    const panel = page.locator('section[aria-labelledby=compare-heading]');
    const toggle = panel.getByRole('button', { name: /只看不同/ });
    const matrix = panel.locator('.compare-table-wrap');
    const mobileUI = panel.locator('.compare-mobile');
    const pickers = mobileUI.locator('select');
    const tabs = panel.locator('.compare-table thead th');
    const shown = mobile ? mobileUI : matrix;
    await shown.waitFor();
    assert.equal(await (mobile ? matrix : mobileUI).isVisible(), false);
    const checkLayout = async () => {
      const layout = await shown.evaluate((node) => {
        const r = node.getBoundingClientRect();
        return r.left >= -1 && r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
      });
      assert(layout, 'comparison spills outside viewport');
    };
    await checkLayout();
    const rights = presets.map((o) => membership(game, o));
    const content = game.entitlements.filter((e) => !e.isCrossGame && !e.isPlayableComponent && !e.isUnlisted);
    const diffCount = (i, j) => content.filter((e) => rights[i].has(e.id) !== rights[j].has(e.id)).length;
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    if (mobile) {
      const left = pickers.nth(0);
      const right = pickers.nth(1);
      const verifyPair = async (i, j) => {
        assert.equal(await left.inputValue(), presets[i].id);
        assert.equal(await right.inputValue(), presets[j].id);
        const rows = await mobileUI
          .locator('.compare-mobile-row')
          .evaluateAll((nodes) =>
            nodes.map((n) => [
              n.querySelector('span').textContent,
              ...Array.from(n.querySelectorAll('.compare-mobile-pair div'), (d) => d.textContent),
            ]),
          );
        assert.equal(rows.length, diffCount(i, j), 'mobile difference count for selected A/B');
        const expected = content.filter((e) => rights[i].has(e.id) !== rights[j].has(e.id));
        for (const [index, e] of expected.entries()) {
          assert.deepEqual(rows[index], [
            e.nameZh,
            'A：' + (rights[i].has(e.id) ? '包含' : '不含'),
            'B：' + (rights[j].has(e.id) ? '包含' : '不含'),
          ]);
        }
        if (!expected.length) assert.match(await mobileUI.innerText(), /没有差异|完全一致/);
        assert(await left.locator('option[value="' + presets[j].id + '"]').isDisabled(), 'B selectable as A');
        assert(await right.locator('option[value="' + presets[i].id + '"]').isDisabled(), 'A selectable as B');
      };
      await verifyPair(0, 1);
      const keys = presets.map((o) => o.id);
      for (const select of [left, right]) {
        assert.deepEqual(await select.locator('option').evaluateAll((opts) => opts.map((o) => o.value)), keys);
        assert((await select.boundingBox()).height >= 44);
      }
      const last = presets.length - 1;
      if (last > 1) {
        await right.selectOption(presets[last].id);
        await verifyPair(0, last);
        await left.selectOption(presets[1].id);
        await verifyPair(1, last);
      }
      result.pairs = last > 1 ? 3 : 1;
    } else {
      assert.equal(await tabs.count(), 2 + presets.length, 'desktop edition count');
      const texts = await tabs.allInnerTexts();
      for (const [i, offer] of presets.entries()) assert(texts[i + 2].includes(offer.nameZh), offer.id);
      const expected = content.filter((e) => new Set(rights.map((mask) => mask.has(e.id))).size > 1);
      const rows = await matrix
        .locator('tbody tr.is-diff')
        .evaluateAll((nodes) => nodes.map((n) => [...n.cells].slice(2).map((c) => c.textContent)));
      assert.deepEqual(
        rows,
        expected.map((e) => rights.map((mask) => (mask.has(e.id) ? '包含' : '—'))),
      );
      result.differences = rows.length;
      await tabs.last().scrollIntoViewIfNeeded();
    }
    await checkLayout();
    const together = presets.find(
      (o) => o.offerKind === 'together' && o.grants.some((g) => g.entitlementId === game.baseEntitlementId),
    );
    if (together) {
      const baseOffer = presets.find((o) => o.editionTier === 'base');
      const owned = (o) => page.locator('button[data-preset="' + o.id + '"]').click();
      const status = () =>
        mobile
          ? pickers
              .first()
              .locator('option[value="' + together.id + '"]')
              .textContent()
          : tabs.nth(presets.indexOf(together) + 2).innerText();
      await owned(baseOffer);
      assert.match(await status(), /已拥有部分.*不可购买/);
      await owned(together);
      assert.match(await status(), /已拥有/);
      assert.doesNotMatch(await status(), /部分|不可购买/);
      result.together = together.id;
    }
    await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    if (shots) await page.screenshot({ path: path.join(shots, id + '-' + mode + '.png'), animations: 'disabled' });
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await shown.locator(mobile ? '.compare-mobile-row' : 'tbody tr').count(), content.length);
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 740 });
      await checkLayout();
    }
    console.log('PASS', id, mode, result.editions, 'options');
  } catch (err) {
    result.error = err.message.slice(0, 380);
    errors.push(id + ' ' + mode + ' ' + result.error);
    console.error('FAIL', id, mode, result.error);
  } finally {
    results.push(result);
    await page.close();
  }
}

try {
  for (const id of selected) {
    await check(id, false);
    await check(id, true);
  }
} finally {
  await browser.close();
  if (shots) fs.writeFileSync(path.join(shots, 'checks.json'), JSON.stringify({ results, errors }, null, 2));
}
assert.equal(results.length, selected.length * 2);
assert.deepEqual(errors, []);
