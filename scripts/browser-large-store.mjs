// Real Store + Chromium acceptance. No mocked prices, no account or purchase action.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { cases, read } from './large-store-cases.mjs';
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:8796';
const root =
  process.env.SCREENSHOT_DIR || path.join(process.env.USERPROFILE, 'Documents', 'Steam-V2.1-QA', 'preview');
const raw = path.join(root, 'responses');
fs.mkdirSync(raw, { recursive: true });
const known = read('plans').results;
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
const errors = [];
const report = [];
const subset = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : undefined;
const modes = process.env.DEVICES?.split(',') ?? ['desktop', 'mobile'];
function equalSet(one, two, what) {
  assert.deepEqual([...new Set(one)].sort(), [...new Set(two)].sort(), what);
}
try {
  for (const { id, query } of cases) {
    if (subset && !subset.includes(id)) continue;
    for (const mode of modes) {
      const viewport = mode === 'mobile' ? mobile : desktop;
      const context = await browser.newContext({
        viewport,
        isMobile: mode === 'mobile',
        hasTouch: mode === 'mobile',
        deviceScaleFactor: 1,
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const folder = path.join(root, String(id), mode);
      fs.mkdirSync(folder, { recursive: true });
      const result = {
        id,
        mode,
        query,
        checks: 0,
        shots: [],
        issues: [],
        start: new Date().toISOString(),
        steps: [],
        titles: [],
        priceLinks: 0,
      };
      page.on('pageerror', (e) => result.issues.push(e.message.slice(0, 120)));
      page.on('response', (r) => {
        if (r.status() >= 400 && r.url().startsWith(base + '/api/'))
          result.issues.push(r.status() + ' ' + new URL(r.url()).pathname);
      });
      const shot = async (name, selector) => {
        const width = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
        assert(width[0] + 1 >= width[1], name + ' horizontal overflow ' + width);
        await page.evaluate(() => document.fonts.ready);
        const capture = { path: path.join(folder, name + '.png'), animations: 'disabled', timeout: 25000 };
        if (selector) await page.locator(selector).screenshot(capture);
        else await page.screenshot(capture);
        result.shots.push(name);
      };
      try {
        const start = Date.now();
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const search = page.locator('input[role=combobox]');
        await search.waitFor();
        result.homeMs = Date.now() - start;
        const keyTime = Date.now();
        await search.fill(query);
        const first = page.locator('.search-option').first();
        await page
          .locator('.search-option')
          .filter({ hasText: new RegExp('AppID\\s*' + id + '\\b') })
          .first()
          .waitFor();
        result.searchMs = Date.now() - keyTime;
        assert.match(await first.innerText(), new RegExp('AppID\\s*' + id + '\\b'), 'rank 1');
        await shot('search');
        const detail = page.waitForResponse((r) => r.url() === base + '/api/games/' + id + '?region=CN', {
          timeout: 48000,
        });
        const t0 = Date.now();
        await first.click();
        const response = await detail;
        const data = await response.json();
        const parent = data.game;
        assert.equal(data.payload?.region, 'CN');
        assert.equal(parent?.appId, id, 'wrong page after search');
        result.cache = data.payload.cache;
        fs.writeFileSync(path.join(folder, 'response.json'), JSON.stringify(data));
        if (mode === modes[0]) fs.writeFileSync(path.join(raw, id + '.json'), JSON.stringify(data));
        assert(parent.storeScope, 'lacks structured graph');
        assert(!parent.storeScope.retryAt, 'partial Store data ' + parent.evidenceGaps?.join(' / '));
        assert(parent.storeScope.verifiedIds.length >= 15);
        result.verified = parent.storeScope.verifiedIds.length;
        assert.equal(new URL(page.url()).pathname, '/game/' + id + '/');
        const titles = parent.storeScope.titles;
        if (titles) {
          await page.locator('#launcher-title').waitFor();
          assert.equal(await page.locator('.primary-verdict-card').count(), 0);
          assert.equal(await page.locator('[data-work]').count(), titles.length);
          assert.equal(titles.length, 6);
          for (const work of titles) {
            const card = page.locator('[data-work="' + work.appId + '"]');
            assert.equal(await card.locator('a').last().getAttribute('href'), work.storeUrl);
            for (const m of work.storeScope.modes) assert((await card.innerText()).includes(m));
          }
          result.launcherMs = Date.now() - t0;
          await page.locator('.launcher-grid img').evaluateAll((list) =>
            list.forEach((tag) => {
              tag.loading = 'eager';
            }),
          );
          await page
            .waitForFunction(
              () => [...document.querySelectorAll('.launcher-grid img')].every((img) => img.complete),
              null,
              { timeout: 9000 },
            )
            .catch(() => {});
          result.images = await page
            .locator('.launcher-grid img')
            .evaluateAll((list) => list.filter((img) => img.naturalWidth > 0).length);
          await shot('works', '.launcher');
        }
        const ordered = titles
          ? [...titles].sort((a, b) => Number(b.appId === 4435490) - Number(a.appId === 4435490))
          : [parent];
        for (const [index, g] of ordered.entries()) {
          const spec = known.find((s) => s.appId === g.appId);
          assert(spec);
          if (titles)
            await page
              .locator('[data-work="' + g.appId + '"] a')
              .first()
              .click();
          const verdict = page.locator('.primary-verdict-card');
          await verdict.waitFor();
          if (!index) result.detailMs = Date.now() - t0;
          assert.equal(await verdict.getAttribute('data-game'), String(g.appId));
          assert.equal(new URL(page.url()).pathname, '/game/' + g.appId + '/');
          assert.equal((await page.locator('#game-title').innerText()).trim(), g.nameZh);
          assert.doesNotMatch(await page.locator('main').innerText(), /全部已收录/);
          const none = page.locator('[aria-label="选择已拥有版本"] button').first();
          const preset = (key) => page.locator('button[data-preset="' + key + '"]');
          const goalButton = (k) => page.locator('button[data-goal="' + k + '"]');
          const check = async (label, goal) => {
            const expected = spec.scenarios.find((s) => s.label === label && s.goal === goal);
            assert(expected);
            const total = amount(await verdict.locator('.verdict-total').innerText());
            assert.equal(total, expected.total, g.appId + ' ' + label + ' ' + goal);
            assert.equal(await goalButton(goal).getAttribute('aria-pressed'), 'true', 'wrong active goal');
            const steps = await page
              .locator('.plan-card.is-primary [data-step]')
              .evaluateAll((nodes) =>
                nodes.map((n) => [
                  n.dataset.step,
                  n.querySelector('a.btn-commerce')?.href,
                  n.querySelector('.price-num')?.textContent,
                ]),
              );
            const current = [];
            for (const [i, [key, href, value]] of steps.entries()) {
              const step = expected.steps[i];
              assert(step, 'unexpected extra product ' + key);
              const o = g.offers.find((x) => x.id === key);
              assert(o, 'unknown item on plan');
              assert.equal(href, o.storeUrl);
              assert.equal(amount(value), step.amount, 'expected ordered charge ' + key);
              assert.equal(key, step.id);
              current.push([key, step.amount]);
            }
            assert.equal(steps.length, expected.steps.length, 'step count');
            assert.equal(
              steps.reduce((a, s) => a + amount(s[2]), 0),
              total,
            );
            if (steps.length && g.dataTrust === 'partial') assert.doesNotMatch(await verdict.innerText(), /最低/);
            result.checks++;
            result.steps.push({ appId: g.appId, label, goal, total, items: current });
          };
          const set = async (label, goal) => {
            await goalButton(goal).click();
            await check(label, goal);
          };
          await none.click();
          assert.equal(await none.getAttribute('aria-pressed'), 'true');
          await set('none', 'story');
          if (!index) await shot('none', '.game-hero-band');
          await set('none', 'playable');
          await set('none', 'all_dlc');
          if (!index) await shot('none-all', '.game-hero-band');
          const more = page.locator('#store-catalog button[aria-expanded="false"]');
          if (await more.count()) await more.click();
          const catalog = page.locator('#store-catalog');
          const observedRows = await catalog
            .locator('[data-dlc]')
            .evaluateAll((ns) => ns.map((n) => Number(n.dataset.dlc)));
          const expectedRows = g.entitlements.filter(
            (e) => !e.isCrossGame && !e.isUnlisted && e.appId && e.appId !== g.appId,
          );
          equalSet(
            observedRows,
            expectedRows.map((e) => e.appId),
            'catalog membership',
          );
          assert.equal(observedRows.length, new Set(observedRows).size);
          for (const e of g.storeScope.verifiedIds) assert(observedRows.includes(e), 'missing listed DLC ' + e);
          const details = catalog.locator('details.catalog-other');
          for (const block of await details.all()) await block.locator('summary').first().click();
          const rendered = await catalog.evaluate((n) => {
            return [...n.querySelectorAll('[data-product],[data-sale],[data-extra],[data-variant]')].map((row) => {
              const links = row.querySelectorAll(':scope > .offer-actions a, :scope > a');
              const val =
                row.querySelector(':scope > .offer-actions .price-num')?.innerText ?? links[0]?.innerText;
              return [
                row.dataset.product || row.dataset.extra || row.dataset.sale || row.dataset.variant,
                links[0]?.href,
                val,
              ];
            });
          });
          const screen = new Map(rendered.map(([k, url, t]) => [k, [url, t]]));
          for (const item of [...g.offers, ...g.storeScope.otherOffers]) {
            assert(screen.has(item.id), 'not displayed ' + item.id);
            const [href, v] = screen.get(item.id);
            assert.equal(href, item.storeUrl ?? item.url, 'link mismatch ' + item.id);
            const quote = item.prices ? item.prices.CN.priceMinor : item.priceMinor;
            if (quote !== null) {
              const parsed = v?.match(/¥\s*[\d,]+\.\d{2}/)?.[0] ?? v;
              assert.equal(amount(parsed), quote, 'catalog quote ' + item.id);
            }
            result.priceLinks++;
          }
          if (!index) {
            await shot('catalog', '#store-catalog');
            await page.locator('#store-catalog').evaluate((e) => e.scrollIntoView({ block: 'start' }));
            await shot('catalog-top');
          }
          for (const block of await details.all()) await block.locator('summary').first().click();
          await preset(spec.basic).click();
          assert.equal(await preset(spec.basic).getAttribute('aria-pressed'), 'true');
          assert.equal(await none.getAttribute('aria-pressed'), 'false');
          await check('base', 'all_dlc');
          if (!index) await shot('base', '.game-hero-band');
          await set('base', 'story');
          await set('base', 'playable');
          await set('base', 'all_dlc');
          const box = catalog.locator('[data-dlc="' + spec.partial.split('/')[1] + '"] input[type=checkbox]');
          await box.check();
          assert(await box.isChecked());
          assert.equal(await preset(spec.basic).getAttribute('aria-pressed'), 'true');
          await check('partial', 'all_dlc');
          const partialValue = amount(await verdict.locator('.verdict-total').innerText());
          if (!index) await shot('partial', '.game-hero-band');
          await set('partial', 'story');
          await set('partial', 'playable');
          await set('partial', 'all_dlc');
          await box.uncheck();
          assert(!(await box.isChecked()));
          await check('base', 'all_dlc');
          assert(amount(await verdict.locator('.verdict-total').innerText()) > partialValue, 'manual change');
          if (spec.premium) {
            await preset(spec.premium).click();
            assert.equal(await preset(spec.premium).getAttribute('aria-pressed'), 'true');
            await check('advanced', 'all_dlc');
            if (!index) await shot('advanced', '.game-hero-band');
            await set('advanced', 'story');
            await set('advanced', 'playable');
            if (titles) {
              await none.click();
              await page.locator('[data-product="' + spec.premium + '"] button').click();
              await check('full-edition', 'custom');
              await shot('vault', '.game-hero-band');
              await preset(spec.basic).click();
              await check('upgrade', 'custom');
              await shot('upgrade', '.game-hero-band');
              await preset(spec.premium).click();
              assert.equal(amount(await verdict.locator('.verdict-total').innerText()), 0);
            }
          }
          for (const scenario of spec.scenarios.filter((s) => s.label.startsWith('edition/'))) {
            const key = scenario.label.slice('edition/'.length);
            const opt = g.offers.find((o) => o.id === key);
            // For an upgrade folded into an equivalent full edition, select that
            // edition in the UI. It must cover exactly the upgrade plus the base.
            let clickable = key;
            if (!(await preset(key).count())) {
              assert.equal(opt.editionTier, 'upgrade');
              const wanted = [...new Set([g.baseEntitlementId, ...opt.grants.map((x) => x.entitlementId)])].sort();
              const replacement = g.offers.find(
                (o) =>
                  o.isEditionPreset &&
                  o.grants
                    .map((g) => g.entitlementId)
                    .sort()
                    .join('|') === wanted.join('|'),
              );
              assert(replacement);
              clickable = replacement.id;
            }
            await none.click();
            if (!opt.grants.some((x) => x.entitlementId === g.baseEntitlementId)) await preset(spec.basic).click();
            await preset(clickable).click();
            assert.equal(await preset(clickable).getAttribute('aria-pressed'), 'true');
            await set(scenario.label, scenario.goal);
          }
          await none.click();
          await set('none', 'story');
          result.titles.push(g.appId);
          if (titles && index < ordered.length - 1) {
            await page
              .getByRole('button', { name: /切换作品/ })
              .first()
              .click();
            await page.locator('#launcher-title').waitFor();
          }
        }
        assert.deepEqual(result.issues, []);
        result.passed = true;
        console.log(
          'PASS',
          id,
          mode,
          result.checks,
          'links',
          result.priceLinks,
          'ms',
          result.searchMs,
          result.detailMs,
          result.cache,
        );
      } catch (e) {
        errors.push(id + ' ' + mode + ' ' + e.message.slice(0, 130));
        console.log('FAIL', id, mode, e.stack.slice(0, 620));
        result.error = e.stack.slice(0, 900);
        await page.screenshot({ path: path.join(folder, 'failed.png') }).catch(() => {});
      } finally {
        fs.writeFileSync(path.join(folder, 'checks.json'), JSON.stringify(result, null, 2));
        report.push(result);
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}
const totals = {
  browsers: report.length,
  passed: report.filter((r) => r.passed).length,
  scenarios: report.reduce((a, b) => a + b.checks, 0),
  shots: report.reduce((a, b) => a + b.shots.length, 0),
  catalogLinkChecks: report.reduce((a, b) => a + b.priceLinks, 0),
};
console.log(totals);
fs.writeFileSync(path.join(root, 'browser-report.json'), JSON.stringify({ totals, report }, null, 2));
assert(report.length > 0, 'no games tested');
assert.equal(report.length, (subset?.length ?? cases.length) * modes.length);
assert.deepEqual(errors, []);
