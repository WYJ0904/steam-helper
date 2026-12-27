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

const GAMES = [
  { id: 1659040, slug: 'hitman', label: 'HITMAN WoA' },
  { id: 397540, slug: 'bl3', label: 'Borderlands 3' },
  { id: 782330, slug: 'doom', label: 'DOOM Eternal' },
  { id: 292030, slug: 'witcher3', label: 'The Witcher 3' },
  { id: 812140, slug: 'ac-odyssey', label: 'AC Odyssey' },
  { id: 2231380, slug: 'breakpoint', label: 'Ghost Recon Breakpoint' },
  { id: 1091500, slug: 'cp2077', label: 'Cyberpunk 2077' },
];

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

async function getPresets(page) {
  return page.locator('[aria-label="选择已拥有版本"] button.filter-pill').allTextContents();
}

async function readVerdict(page) {
  return clean(await page.textContent('.primary-verdict-card'));
}

async function readBanner(page) {
  const loc = page.locator('.trial-banner');
  if ((await loc.count()) === 0) return '(curated)';
  return clean(await loc.first().textContent());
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
      const t = msg.text();
      if (!t.includes('404 (Not Found)')) errors.push(`console.error: ${t}`);
    }
  });

  const report = [];

  try {
    for (const g of GAMES) {
      console.log(`\n=== [${g.label} (${g.id})] ===`);
      await page.goto(`${BASE_URL}/game/${g.id}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#game-title', { timeout: 45000 });

      // If dynamic game is batch-loading DLCs, wait for completion (up to 45s)
      await page
        .waitForFunction(
          () => !document.querySelector('.trial-banner')?.textContent?.includes('正在补全 DLC'),
          { timeout: 45000 },
        )
        .catch(() => {});

      await page.waitForTimeout(300);
      const banner = await readBanner(page);
      const presets = (await getPresets(page)).map(clean);
      console.log('  BANNER:', banner);
      console.log('  PRESETS:', JSON.stringify(presets));

      // IRONCLAD CHECK: Every preset button label MUST be unique!
      const uniquePresets = new Set(presets);
      assert.equal(uniquePresets.size, presets.length, `Duplicate preset labels in ${g.label}: ${JSON.stringify(presets)}`);

      const row = { game: `${g.label} (${g.id})`, banner, presets, scenarios: {} };

      // 1) 未购买 + 完整剧情
      await page.locator('[aria-label="选择已拥有版本"] button', { hasText: '未购买' }).click();
      await page.locator('[aria-label="选择目标范围"] button', { hasText: '完整剧情' }).click();
      await page.waitForTimeout(150);
      row.scenarios.unowned_story = await readVerdict(page);

      // 2) 未购买 + 全部可玩内容
      await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
      await page.waitForTimeout(150);
      row.scenarios.unowned_playable = await readVerdict(page);

      // 3) 已有本体 (if preset exists)
      const basePreset = presets.find((p) => p === '有完整本体' || p === '有标准版' || p === '有本体');
      if (basePreset) {
        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: basePreset }).first().click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '完整剧情' }).click();
        await page.waitForTimeout(150);
        row.scenarios.base_story = await readVerdict(page);
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
        await page.waitForTimeout(150);
        row.scenarios.base_playable = await readVerdict(page);
      }

      // 4) 已有高级版本 (Deluxe / Super Deluxe / Gold / Ultimate)
      const advPreset = presets.find((p) => /豪华|黄金|终极|超级豪华/.test(p));
      if (advPreset) {
        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: advPreset }).first().click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '完整剧情' }).click();
        await page.waitForTimeout(150);
        row.scenarios.adv_story = await readVerdict(page);
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
        await page.waitForTimeout(150);
        row.scenarios.adv_playable = await readVerdict(page);
      }

      // Specific V1.3.1 invariant checks per game:
      if (g.id === 1659040) {
        // Part One -> Upgrade Pack sub/1230412 (¥88.40) beats Full Base (¥95.20)!
        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: '部分章节' }).first().click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '完整剧情' }).click();
        await page.waitForTimeout(200);
        const partOneStory = await readVerdict(page);
        row.scenarios.part_one_story = partOneStory;
        assert.ok(partOneStory.includes('Upgrade Pack'), `HITMAN Part One should recommend Upgrade Pack sub/1230412! Got: ${partOneStory}`);
        assert.ok(partOneStory.includes('88.40'), `HITMAN Upgrade Pack price ¥88.40 expected! Got: ${partOneStory}`);
        await page.screenshot({ path: path.join(SHOT_DIR, 'hitman-partone-upgrade-1440.png') });

        // Owning Deluxe Edition MUST NOT recommend buying Deluxe Pack DLCs again (bundle/30335, 1829587, 1829590, 1829591)!
        assert.ok(!row.scenarios.adv_story.includes('HITMAN 2 Expansion'), `HITMAN Deluxe must NOT re-buy HITMAN 2 Expansion! Got: ${row.scenarios.adv_story}`);
        assert.ok(!row.scenarios.adv_playable.includes('Deluxe Pack'), `HITMAN Deluxe must NOT re-buy Deluxe Pack! Got: ${row.scenarios.adv_playable}`);
        assert.ok(!row.scenarios.adv_playable.includes('Seven Deadly Sins'), `HITMAN Deluxe must NOT re-buy Seven Deadly Sins! Got: ${row.scenarios.adv_playable}`);
        assert.ok(!row.scenarios.adv_playable.includes('Upgrade Pack'), `HITMAN Deluxe must NOT recommend Upgrade Pack! Got: ${row.scenarios.adv_playable}`);

        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: '有豪华版' }).first().click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, 'hitman-deluxe-1440.png') });
      }

      if (g.id === 397540) {
        // Restored strict assertion: bundle/94516 reveals true identity "无主之地3：终极版", uses official ¥67.83 price, and marks personalized estimate!
        assert.ok(row.scenarios.unowned_story.includes('50.85'), `BL3 unowned story should recommend Super Deluxe ¥50.85! Got: ${row.scenarios.unowned_story}`);
        assert.ok(row.scenarios.unowned_playable.includes('无主之地3：终极版'), `BL3 bundle/94516 true identity missing! Got: ${row.scenarios.unowned_playable}`);
        assert.ok(row.scenarios.unowned_playable.includes('67.83'), `BL3 bundle/94516 official ¥67.83 missing! Got: ${row.scenarios.unowned_playable}`);
        assert.ok(row.scenarios.unowned_playable.includes('估算'), `BL3 complete bundle must be labeled 估算! Got: ${row.scenarios.unowned_playable}`);
        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: '未购买' }).click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '全部可玩内容' }).click();
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, 'bl3-1440.png') });
      }

      if (g.id === 782330) {
        // Ancient Gods MUST NOT appear as a preset button!
        assert.ok(!presets.some((p) => /Ancient Gods|扩展包|第2章/i.test(p)), `DOOM Eternal Ancient Gods MUST NOT be an edition preset! Got: ${JSON.stringify(presets)}`);
        // Official Steam truth (BUG-01): sub/370432 contains app/1098291 (requires base) & app/4764470 (DLC bubble) -> MUST require app/782330!
        const doomApi = await page.evaluate(async () => (await fetch('/api/games/782330?region=CN')).json());
        const agExp = doomApi.game?.offers?.find((o) => o.id === 'sub/370432');
        assert.deepEqual(agExp?.requires, ['app/782330'], `DOOM sub/370432 MUST require app/782330, got: ${JSON.stringify(agExp?.requires)}`);
        await page.locator('[aria-label="选择已拥有版本"] button', { hasText: '未购买' }).click();
        await page.locator('[aria-label="选择目标范围"] button', { hasText: '完整剧情' }).click();
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, 'doom-1440.png') });
      }

      if (g.id === 292030) {
        // Witcher 3 has unpriced story DLC (旧时曲) -> MUST flag data incomplete!
        assert.ok(banner.includes('数据不完整'), `Witcher 3 must flag incomplete trust due to unpriced 旧时曲! Got: ${banner}`);
        await page.screenshot({ path: path.join(SHOT_DIR, 'witcher3-1440.png') });
      }

      if (g.id === 812140) {
        // AC Odyssey Deluxe/Gold/Ultimate incomplete -> MUST flag data incomplete AND Season Pass in story goal!
        assert.ok(banner.includes('数据不完整'), `AC Odyssey must flag incomplete trust! Got: ${banner}`);
        assert.ok(row.scenarios.base_story.includes('Season Pass') || row.scenarios.base_story.includes('39.60'), `AC Odyssey Season Pass (¥39.60) should cover story DLCs! Got: ${row.scenarios.base_story}`);
        await page.screenshot({ path: path.join(SHOT_DIR, 'ac-odyssey-1440.png') });
      }

      if (g.id === 2231380) {
        // Breakpoint Year 1 Pass contains story -> included in base_story AND incomplete trust flagged!
        assert.ok(banner.includes('数据不完整'), `Breakpoint must flag incomplete trust! Got: ${banner}`);
        assert.ok(row.scenarios.base_story.includes('Year 1 Pass') || row.scenarios.base_story.includes('49.50'), `Breakpoint Year 1 Pass should be in story goal! Got: ${row.scenarios.base_story}`);
        await page.screenshot({ path: path.join(SHOT_DIR, 'breakpoint-1440.png') });
      }

      if (g.id === 1091500) {
        assert.ok(row.scenarios.unowned_story.includes('164.50'), `CP2077 unowned story should be ¥164.50! Got: ${row.scenarios.unowned_story}`);
        assert.ok(row.scenarios.base_story.includes('89.40'), `CP2077 owned base story should be ¥89.40! Got: ${row.scenarios.base_story}`);
      }

      // Check zero horizontal overflow at 1440px
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, `Horizontal overflow at 1440px on ${g.label}`);

      console.log('  SCENARIOS:', JSON.stringify(row.scenarios, null, 2));
      report.push(row);
    }

    assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
    console.log('\n[E2E V1.3.1] ALL 7 GAMES × 5 SCENARIOS PASSED!');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('[E2E V1.3.1] FAILED:', err);
  process.exit(1);
});
