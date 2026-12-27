import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { buildDynamicGameRecord, mergeDlcBatchIntoGame, recordUnresolvedDlcIds } from '../dist-qa/lib/steamParser.js';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import { resolveEffectiveOwned } from '../dist-qa/solver/ownership.js';

const execFileAsync = promisify(execFile);

test('mergeDlcBatchIntoGame rejects invalid timestamps and skips invalid package IDs', () => {
  const base = buildDynamicGameRecord({
    appId: 910001,
    name: 'Merge Guard Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/910001/header.jpg',
    packages: [
      { id: 80001, name: 'Base', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 910001, name: 'Base' }] },
    ],
    bundles: [],
    allDlcIds: [910002],
    loadedDlcs: [],
    nowIso: '2026-12-26T10:00:00Z',
  });

  assert.throws(
    () => mergeDlcBatchIntoGame(base, [], 'CN', 'not-a-timestamp'),
    /Invalid mergeDlcBatchIntoGame timestamp/i,
  );

  const merged = mergeDlcBatchIntoGame(
    base,
    [
      {
        appid: 910002,
        name: 'Module One',
        shortDescription: 'extra stage',
        isFree: false,
        currency: 'CNY',
        priceMinor: 2000,
        initialPriceMinor: 2000,
        discountPercent: 0,
        packages: [0, -5, 80002],
      },
    ],
    'CN',
    '2026-12-26T11:00:00Z',
  );
  const dlcOffer = merged.offers.find((o) => o.id === 'sub/80002');
  assert.ok(dlcOffer, 'must skip invalid package IDs 0 and -5 and use 80002');
  assert.equal(dlcOffer.prices.CN?.fetchedAt, '2026-12-26T11:00:00.000Z');
});

test('audit-cache-100.mjs --supplement validates DLC ownership/prices/timestamps and separates complexity tiers', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'steam-audit-supp-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const suppDir = path.join(tmpRoot, 'supp');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.mkdir(suppDir, { recursive: true });

  try {
    // Game 1: single_base_only (no DLCs, no bundles) -> pass_single_base_offline
    await fs.writeFile(
      path.join(cacheDir, '1001.json'),
      JSON.stringify({
        appId: 1001,
        name: 'Single Base Game',
        region: 'CN',
        capturedAt: '2026-12-26T10:00:00Z',
        packages: [
          { id: 10010, name: 'Single Base Game', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 1001, name: 'Single Base Game' }] },
        ],
        bundles: [],
        allDlcIds: [],
        loadedDlcs: [],
      }),
    );

    // Game 2: complex multi-edition with 1 cached DLC, 1 valid supplement DLC (+8h so base expires at replay!),
    // and several rejected/unpriced supplement files
    await fs.writeFile(
      path.join(cacheDir, '2001.json'),
      JSON.stringify({
        appId: 2001,
        name: 'Complex Game',
        region: 'CN',
        capturedAt: '2026-12-26T10:00:00Z',
        packages: [
          { id: 20010, name: 'Complex Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 2001, name: 'Complex Game' }] },
          { id: 20011, name: 'Complex Game Deluxe', currency: 'CNY', priceMinor: 14000, initialPriceMinor: 18000, discountPercent: 22, apps: [{ id: 2001, name: 'Complex Game' }, { id: 2101, name: 'Cached DLC' }, { id: 2102, name: 'Supp DLC' }] },
        ],
        bundles: [],
        allDlcIds: [2101, 2102, 2103, 2104, 2105, 2106, 2107],
        loadedDlcs: [
          { appid: 2101, name: 'Cached DLC', isFree: false, currency: 'CNY', priceMinor: 3000, initialPriceMinor: 3000, discountPercent: 0, packages: [21010] },
        ],
      }),
    );

    const writeSupp = (name, obj) => fs.writeFile(path.join(suppDir, name), JSON.stringify(obj));

    // Reused (already in loadedDlcs) — must NOT refresh original timestamp
    await writeSupp('2101.json', {
      url: 'https://store.steampowered.com/api/appdetails?appids=2101&cc=cn&l=schinese',
      id: 2101,
      appId: 2001,
      at: '2026-12-26T18:00:00Z',
      success: true,
      type: 'dlc',
      fullgame: { appid: '2001' },
      name: 'Cached DLC Updated',
      is_free: false,
      price_overview: { currency: 'CNY', initial: 3000, final: 1500, discount_percent: 50 },
      packages: [21010],
    });
    // Valid supplement DLC at +8h (causes base capturedAt 10:00 + 6h = 16:00 to be expired at replay 18:00:01!)
    await writeSupp('2102.json', {
      url: 'https://store.steampowered.com/api/appdetails?appids=2102&cc=cn&l=schinese',
      id: 2102,
      appId: 2001,
      at: '2026-12-26T18:00:00Z',
      success: true,
      type: 'dlc',
      fullgame: { appid: 2001 },
      name: 'Supp DLC',
      short_description: '<p>new story campaign</p>',
      is_free: false,
      price_overview: { currency: 'CNY', initial: 5000, final: 2500, discount_percent: 50 },
      packages: [21020],
    });
    // Valid DLC with final:0 and is_free:false -> must remain unpriced (NOT 0!)
    await writeSupp('2103.json', {
      url: 'https://store.steampowered.com/api/appdetails?appids=2103&cc=cn&l=schinese',
      id: 2103,
      appId: 2001,
      at: '2026-12-26T11:00:00Z',
      success: true,
      type: 'dlc',
      fullgame: { appid: '2001' },
      name: 'Unpriced Story DLC',
      short_description: 'new story',
      is_free: false,
      price_overview: { currency: 'CNY', initial: 0, final: 0, discount_percent: 0 },
      packages: [],
    });
    // Rejected: wrong parent
    await writeSupp('2104.json', {
      id: 2104, appId: 2001, at: '2026-12-26T11:00:00Z', success: true, type: 'dlc',
      fullgame: { appid: '9999' }, name: 'Wrong Parent', is_free: false, packages: [],
    });
    // Rejected: not dlc
    await writeSupp('2105.json', {
      id: 2105, appId: 2001, at: '2026-12-26T11:00:00Z', success: true, type: 'game',
      fullgame: { appid: '2001' }, name: 'Not DLC', is_free: false, packages: [],
    });
    // Rejected: success=false
    await writeSupp('2106.json', {
      id: 2106, appId: 2001, at: '2026-12-26T11:00:00Z', success: false, type: 'dlc',
      fullgame: { appid: '2001' }, name: 'Failed', is_free: false, packages: [],
    });
    // Rejected: currency mismatch (USD in CN run)
    await writeSupp('2107.json', {
      id: 2107, appId: 2001, at: '2026-12-26T11:00:00Z', success: true, type: 'dlc',
      fullgame: { appid: '2001' }, name: 'Wrong Cur', is_free: false,
      price_overview: { currency: 'USD', initial: 500, final: 500, discount_percent: 0 }, packages: [],
    });
    // Rejected: id not in allDlcIds
    await writeSupp('2999.json', {
      id: 2999, appId: 2001, at: '2026-12-26T11:00:00Z', success: true, type: 'dlc',
      fullgame: { appid: '2001' }, name: 'Extra Unlisted', is_free: false, packages: [],
    });

    const { stdout } = await execFileAsync(process.execPath, [
      'scripts/audit-cache-100.mjs',
      cacheDir,
      '--region=CN',
      `--supplement=${suppDir}`,
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.totals.gamesAudited, 2);
    assert.equal(report.totals.consistencyAlertCount, 0);
    assert.equal(report.totals.statusCounts.pass_single_base_offline, 1);
    assert.equal(report.totals.statusCounts.insufficient_data, 1);
    assert.deepEqual(report.groupings.pass_single_base_offline, [1001]);

    assert.equal(report.supplementAudit.enabled, true);
    assert.equal(report.supplementAudit.reusedFromCacheCount, 1);
    assert.equal(report.supplementAudit.mergedCount, 2);
    assert.equal(report.supplementAudit.rejectedByReason.wrong_parent, 1);
    assert.equal(report.supplementAudit.rejectedByReason.not_dlc, 1);
    assert.equal(report.supplementAudit.rejectedByReason.success_false, 1);
    assert.equal(report.supplementAudit.rejectedByReason.currency_mismatch, 1);
    assert.equal(report.supplementAudit.rejectedByReason.not_in_all_dlc_ids, 1);
    // Rejected wrong_parent / not_dlc / not_in_all_dlc_ids MUST appear in unverified ownership stats (not 0!)
    assert.ok(report.groupings.withUnverifiedDlcOwnership.includes(2001));
    assert.ok(report.groupings.withProvenDlcConflicts.includes(2001));
    assert.ok(report.groupings.withRejectedOwnershipSupplement.includes(2001));
    assert.ok(report.groupings.withLegacyMissingDlcOwnershipFields.includes(2001));
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementByReason.wrong_parent, 1);
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementByReason.not_dlc, 1);
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementByReason.not_in_all_dlc_ids, 1);
    assert.equal(report.totals.unverifiedOwnershipStats.legacyMissingFieldDlcCount, 1);

    const g2 = report.games.find((g) => g.appId === 2001);
    assert.equal(g2.complexity.complexityTier, 'multi_edition_or_bundle');
    assert.equal(g2.timeWindow.hasMixedTimestamps, true);
    assert.equal(g2.timeWindow.hasExpiredAtReplay, true);
    assert.equal(g2.supplementSummary.mergedPricedCount, 1);
    assert.equal(g2.supplementSummary.mergedUnpricedCount, 1);
    const missingMap = Object.fromEntries(g2.dlcCompleteness.missingDlcDetails.map((d) => [d.id, d.reason]));
    assert.equal(missingMap[2104], 'wrong_parent');
    assert.equal(missingMap[2105], 'not_dlc');
    assert.equal(missingMap[2106], 'success_false');
    assert.equal(missingMap[2107], 'currency_mismatch');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('audit-cache-100.mjs preserves per-item timestamps, flags partial API coverage, detects unverified DLC parents, and emits alternative details', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'steam-audit-v2-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  await fs.mkdir(cacheDir, { recursive: true });

  try {
    // 1) Single-base snapshot marked API-packages-only MUST NOT pass as offline complete
    await fs.writeFile(
      path.join(cacheDir, '5001.json'),
      JSON.stringify({
        appId: 5001,
        name: 'API Only Single Base',
        region: 'CN',
        coverage: 'CN public API packages only, no HTML bundle inference',
        capturedAt: '2026-12-27T00:00:00Z',
        collectionEnded: '2026-12-27T00:00:05Z',
        packages: [
          {
            id: 50010,
            name: 'API Only Single Base',
            currency: 'CNY',
            priceMinor: 6800,
            initialPriceMinor: 6800,
            discountPercent: 0,
            apps: [{ id: 5001, name: 'API Only Single Base' }],
            capturedAt: '2026-12-27T00:00:02Z',
          },
        ],
        bundles: [],
        allDlcIds: [],
        loadedDlcs: [],
      }),
    );

    // 2) Multi-timestamp snapshot where base package is 7h older than DLC + collectionEnded
    //    (must expire base at replay and NOT refresh its timestamp), plus one missing item timestamp
    await fs.writeFile(
      path.join(cacheDir, '5002.json'),
      JSON.stringify({
        appId: 5002,
        name: 'Mixed Timestamp Game',
        region: 'CN',
        capturedAt: '2026-12-27T00:00:00Z',
        collectionEnded: '2026-12-27T07:05:00Z',
        packages: [
          {
            id: 50020,
            name: 'Mixed Timestamp Game',
            currency: 'CNY',
            priceMinor: 10000,
            initialPriceMinor: 10000,
            discountPercent: 0,
            apps: [{ id: 5002, name: 'Mixed Timestamp Game' }],
            capturedAt: '2026-12-27T00:00:00Z',
          },
          {
            id: 50021,
            name: 'Mixed Timestamp Game Deluxe',
            currency: 'CNY',
            priceMinor: 12000,
            initialPriceMinor: 15000,
            discountPercent: 20,
            apps: [{ id: 5002, name: 'Mixed Timestamp Game' }, { id: 5101, name: 'Valid Story DLC' }],
            // Missing capturedAt in a per-item timestamp snapshot -> must flag timestamp issue
          },
        ],
        bundles: [],
        allDlcIds: [5101, 5102],
        loadedDlcs: [
          {
            appid: 5101,
            name: 'Valid Story DLC',
            shortDescription: 'story campaign',
            type: 'dlc',
            fullgame: { appid: '5002' },
            isFree: false,
            currency: 'CNY',
            priceMinor: 4000,
            initialPriceMinor: 4000,
            discountPercent: 0,
            packages: [51010],
            capturedAt: '2026-12-27T07:00:00Z',
          },
          {
            appid: 5102,
            name: 'Cross Game Shared DLC',
            shortDescription: 'story campaign',
            type: 'dlc',
            fullgame: { appid: '999500' },
            isFree: false,
            currency: 'CNY',
            priceMinor: 5000,
            initialPriceMinor: 5000,
            discountPercent: 0,
            packages: [51020],
            capturedAt: '2026-12-27T07:01:00Z',
          },
        ],
      }),
    );

    // 3) Clean multi-offer game with an alternative plan to verify real alternatives[] output
    await fs.writeFile(
      path.join(cacheDir, '5003.json'),
      JSON.stringify({
        appId: 5003,
        name: 'Alternative Output Game',
        region: 'CN',
        capturedAt: '2026-12-27T02:00:00Z',
        packages: [
          { id: 50030, name: 'Alternative Output Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 5003, name: 'Alternative Output Game' }] },
          { id: 50031, name: 'Alternative Output Game Deluxe', currency: 'CNY', priceMinor: 12000, initialPriceMinor: 16000, discountPercent: 25, apps: [{ id: 5003, name: 'Alternative Output Game' }, { id: 5301, name: 'Story Expansion' }] },
        ],
        bundles: [],
        allDlcIds: [5301],
        loadedDlcs: [
          { appid: 5301, name: 'Story Expansion', shortDescription: 'new story campaign', type: 'dlc', fullgame: { appid: 5003 }, isFree: false, currency: 'CNY', priceMinor: 4000, initialPriceMinor: 4000, discountPercent: 0, packages: [53010] },
        ],
      }),
    );

    const { stdout } = await execFileAsync(process.execPath, [
      'scripts/audit-cache-100.mjs',
      cacheDir,
      '--region=CN',
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.schemaVersion, '1.3.1-supplement-audit-v2');
    assert.equal(report.totals.consistencyAlertCount, 0);

    // 1) Partial source single-base must NOT be pass_single_base_offline
    const g1 = report.games.find((g) => g.appId === 5001);
    assert.equal(g1.sourceCoverage.isPartialSource, true);
    assert.equal(g1.auditStatus, 'insufficient_data');
    assert.equal(g1.timeWindow.timestampMode, 'per_item');
    assert.equal(g1.timeWindow.collectionEnded, '2026-12-27T00:00:05.000Z');
    assert.equal(g1.timeWindow.replayAt, '2026-12-27T00:00:06.000Z');
    assert.ok(report.groupings.withPartialSource.includes(5001));
    assert.ok(!report.groupings.pass_single_base_offline.includes(5001));

    // 2) Mixed timestamps + missing item timestamp + expired base + cross-game DLC ownership
    const g2 = report.games.find((g) => g.appId === 5002);
    assert.equal(g2.auditStatus, 'insufficient_data');
    assert.equal(g2.timeWindow.hasMixedTimestamps, true);
    assert.equal(g2.timeWindow.hasTimestampIssue, true);
    assert.equal(g2.timeWindow.missingItemTimestamps.length, 1);
    assert.equal(g2.timeWindow.missingItemTimestamps[0].id, 50021);
    assert.equal(g2.timeWindow.hasExpiredAtReplay, true);
    assert.ok(g2.timeWindow.expiredOfferIdsAtReplay.includes('sub/50020'));
    assert.equal(g2.evidenceGaps.unverifiedOwnershipDlcs.length, 1);
    assert.equal(g2.evidenceGaps.unverifiedOwnershipDlcs[0].appId, 5102);
    assert.equal(g2.evidenceGaps.unverifiedOwnershipDlcs[0].parentAppId, 999500);
    assert.ok(report.groupings.withTimestampIssues.includes(5002));
    assert.ok(report.groupings.withUnverifiedDlcOwnership.includes(5002));

    // 3) Legacy single-timestamp complex game keeps pass_complex_offline and outputs full alternatives[]
    const g3 = report.games.find((g) => g.appId === 5003);
    assert.equal(g3.timeWindow.timestampMode, 'single_snapshot');
    assert.equal(g3.timeWindow.hasTimestampIssue, false);
    assert.equal(g3.auditStatus, 'pass_complex_offline');
    const storyUnowned = g3.scenarios.find((s) => s.ownedState === 'unowned' && s.goal === 'story');
    assert.deepEqual(storyUnowned.primary.offerIds, ['sub/50031']);
    assert.equal(storyUnowned.primary.totalMinor, 12000);
    assert.equal(storyUnowned.alternativeCount, 1);
    assert.equal(storyUnowned.alternatives.length, 1);
    assert.deepEqual(storyUnowned.alternatives[0].offerIds, ['sub/50030', 'sub/53010']);
    assert.equal(storyUnowned.alternatives[0].totalMinor, 14000);
    assert.equal(storyUnowned.alternatives[0].currency, 'CNY');
    assert.equal(storyUnowned.alternatives[0].exhaustive, true);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('steamParser and onDemand reject unverified cross-game/non-DLC ownership without silent loss', async () => {
  const base = buildDynamicGameRecord({
    appId: 870001,
    name: 'Parent Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/870001/header.jpg',
    packages: [
      { id: 87010, name: 'Parent Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 870001, name: 'Parent Game' }], capturedAt: '2026-12-27T01:00:00Z' },
      { id: 87011, name: 'Parent Game Season Pass', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 870002, name: 'Season Pass' }, { id: 870003, name: 'Foreign DLC' }], capturedAt: '2026-12-27T02:00:00Z' },
    ],
    bundles: [],
    allDlcIds: [870002, 870003, 870004, 870005],
    loadedDlcs: [
      { appid: 870003, name: 'Foreign DLC', type: 'dlc', parentAppId: 880000, isFree: false, currency: 'CNY', priceMinor: 3000, initialPriceMinor: 3000, discountPercent: 0, packages: [87030], capturedAt: '2026-12-27T01:30:00Z' },
      { appid: 870004, name: 'Missing Parent DLC', type: 'dlc', parentAppId: null, isFree: false, currency: 'CNY', priceMinor: 2000, initialPriceMinor: 2000, discountPercent: 0, packages: [87040], capturedAt: '2026-12-27T01:31:00Z' },
    ],
    nowIso: '2026-12-27T01:00:00Z',
  });

  // Real per-package capturedAt is preserved
  assert.equal(base.offers.find((o) => o.id === 'sub/87010')?.prices.CN?.fetchedAt, '2026-12-27T01:00:00.000Z');
  assert.equal(base.offers.find((o) => o.id === 'sub/87011')?.prices.CN?.fetchedAt, '2026-12-27T02:00:00.000Z');

  // Foreign DLC and missing-parent DLC remain visible as unknown, NOT purchasable same-game DLC offers,
  // and Foreign DLC is NOT inferred into Season Pass includes
  assert.equal(base.dataTrust, 'partial');
  assert.equal(base.offers.find((o) => o.id === 'sub/87030'), undefined);
  assert.equal(base.offers.find((o) => o.id === 'sub/87040'), undefined);
  assert.equal(base.entitlements.find((e) => e.id === 'app/870002')?.includes, undefined);
  assert.equal(base.entitlements.find((e) => e.id === 'app/870003')?.evidence.sourceLabel, 'Steam DLC 归属冲突（错父）');
  assert.equal(base.entitlements.find((e) => e.id === 'app/870003')?.isCrossGame, true);
  assert.equal(base.entitlements.find((e) => e.id === 'app/870004')?.evidence.sourceLabel, 'Steam DLC 归属待核验');
  assert.ok(base.unknownContents?.some((u) => u.includes('870003')));
  assert.ok(base.unknownContents?.some((u) => u.includes('870004')));

  // mergeDlcBatchIntoGame enforces the exact same rule on non-DLC type and preserves real capturedAt on valid DLCs
  const merged = mergeDlcBatchIntoGame(
    base,
    [
      { appid: 870005, name: 'Actually A Game', type: 'game', parentAppId: 870001, isFree: false, currency: 'CNY', priceMinor: 4000, initialPriceMinor: 4000, discountPercent: 0, packages: [87050], capturedAt: '2026-12-27T03:00:00Z' },
      { appid: 870002, name: 'Season Pass', type: 'dlc', parentAppId: 870001, isFree: false, currency: 'CNY', priceMinor: 4500, initialPriceMinor: 4500, discountPercent: 0, packages: [87020], capturedAt: '2026-12-27T02:30:00Z' },
    ],
    'CN',
    '2026-12-27T04:00:00Z',
  );
  assert.equal(merged.offers.find((o) => o.id === 'sub/87050'), undefined);
  assert.equal(merged.entitlements.find((e) => e.id === 'app/870005')?.evidence.sourceLabel, 'Steam DLC 归属冲突（非 DLC）');
  assert.equal(merged.offers.find((o) => o.id === 'sub/87020')?.prices.CN?.fetchedAt, '2026-12-27T02:30:00.000Z');
  assert.equal(merged.dataTrust, 'partial');

  // onDemand.createSteamLookup validates sd.type and sd.fullgame.appid on fetched DLC items
  const mockFetcher = async (url) => {
    const id = new URL(url.toString()).searchParams.get('appids');
    const fixtures = {
      '870001': { success: true, data: { steam_appid: 870001, name: 'Parent Game', type: 'game', is_free: false, dlc: [870101, 870102, 870103], packages: [] } },
      '870101': { success: true, data: { steam_appid: 870101, name: 'True DLC', type: 'dlc', fullgame: { appid: '870001' }, is_free: false, price_overview: { currency: 'CNY', initial: 3000, final: 3000, discount_percent: 0 } } },
      '870102': { success: true, data: { steam_appid: 870102, name: 'Other Parent DLC', type: 'dlc', fullgame: { appid: '880000' }, is_free: false, price_overview: { currency: 'CNY', initial: 5000, final: 5000, discount_percent: 0 } } },
      '870103': { success: true, data: { steam_appid: 870103, name: 'Wrong Type Item', type: 'game', fullgame: { appid: '870001' }, is_free: true } },
    };
    return new Response(JSON.stringify({ [id]: fixtures[id] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const lookup = createSteamLookup({ allowStore: true, fetcher: mockFetcher, maxDlcFetch: 6 });
  const payload = await lookup.lookup('870001', 'CN');
  const byId = Object.fromEntries((payload.dlcItems ?? []).map((d) => [d.appid, d]));
  assert.equal(byId[870101].parentVerified, true);
  assert.equal(byId[870101].status, 'ok');
  assert.equal(byId[870101].priceMinor, 3000);
  assert.equal(byId[870102].parentVerified, false);
  assert.equal(byId[870102].parentAppId, 880000);
  assert.equal(byId[870102].status, 'unpriced');
  assert.equal(byId[870102].priceMinor, null);
  assert.equal(byId[870103].parentVerified, false);
  assert.equal(byId[870103].type, 'game');
  assert.equal(byId[870103].status, 'unpriced');
  assert.equal(byId[870103].isFree, false);
});

test('mergeDlcBatchIntoGame revokes named unverified package entitlement on proven wrong parent and matches initial load', () => {
  const nowIso = '2026-12-27T01:00:00Z';
  const batchIso = '2026-12-27T01:05:00Z';
  const pkg501 = {
    id: 501,
    name: 'Test Deluxe Edition',
    currency: 'CNY',
    priceMinor: 50000,
    initialPriceMinor: 50000,
    discountPercent: 0,
    apps: [
      { id: 101, name: 'Test' },
      { id: 102, name: 'Test Story Expansion' },
    ],
  };

  // Path A: initial load without DLC details, then batch returns wrong parent 999
  const initial = buildDynamicGameRecord({
    appId: 101,
    name: 'Test',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/101/header.jpg',
    packages: [pkg501],
    bundles: [],
    allDlcIds: [102],
    loadedDlcs: [],
    nowIso,
  });
  const wrongParentDlc = {
    appid: 102,
    name: 'Test Story Expansion',
    type: 'dlc',
    parentAppId: 999,
    isFree: false,
    currency: null,
    priceMinor: null,
    initialPriceMinor: null,
    discountPercent: 0,
    packages: [],
    capturedAt: batchIso,
  };
  const merged = mergeDlcBatchIntoGame(initial, [wrongParentDlc], 'CN', batchIso);

  // Path B: initial load already containing wrong-parent DLC detail
  const direct = buildDynamicGameRecord({
    appId: 101,
    name: 'Test',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/101/header.jpg',
    packages: [pkg501],
    bundles: [],
    allDlcIds: [102],
    loadedDlcs: [wrongParentDlc],
    nowIso,
  });

  for (const [label, g] of [['merged', merged], ['direct', direct]]) {
    assert.equal(g.dataTrust, 'partial', `${label} must be partial`);
    assert.ok(g.incompleteReason && g.incompleteReason.includes('冲突'), `${label} incompleteReason must note conflict`);
    const ent102 = g.entitlements.find((e) => e.id === 'app/102');
    assert.ok(ent102, `${label} must retain app/102`);
    assert.equal(ent102.category, 'unknown', `${label} must revoke story category`);
    assert.equal(ent102.isCrossGame, true, `${label} must mark cross-game`);
    assert.equal(ent102.parentAppId, 999, `${label} must record conflicting parentAppId`);
    assert.equal(ent102.evidence.sourceLabel, 'Steam DLC 归属冲突（错父）', `${label} must distinguish proven conflict`);

    // Official package grant fact preserved, promoted to collection, marked incomplete
    const offer501 = g.offers.find((o) => o.id === 'sub/501');
    assert.ok(offer501, `${label} must preserve sub/501`);
    assert.deepEqual(
      offer501.grants.map((gr) => gr.entitlementId).sort(),
      ['app/101', 'app/102'],
      `${label} must keep official package membership facts`,
    );
    assert.equal(offer501.editionTier, 'collection', `${label} must promote to collection`);
    assert.equal(offer501.isEditionPreset, false, `${label} must not expose as single-game preset`);
    assert.equal(offer501.contentsIncomplete, true, `${label} must mark package incomplete`);

    // Goals MUST NOT auto-include conflicting app/102
    for (const goal of ['story', 'playable', 'all_dlc']) {
      assert.deepEqual(getGoalTargetIds(g, goal, []), ['app/101'], `${label} ${goal} targets must exclude 102`);
    }

    // Recommendations must never claim verified lowest or fully owned
    const recUnowned = buildRecommendation(g, 'CN', [], ['app/101'], {}, Date.parse(batchIso) + 1000);
    assert.equal(recUnowned.hasIncompleteCoverage, true);
    assert.ok(!recUnowned.primary?.isOptimalLabel.includes('已核实方案中最低'));

    const recOwned = buildRecommendation(g, 'CN', ['app/101', 'app/102'], ['app/101'], {}, Date.parse(batchIso) + 1000);
    assert.equal(recOwned.alreadySatisfied, true);
    assert.equal(recOwned.hasIncompleteCoverage, true);
    assert.equal(recOwned.primary?.label, '已知项已齐');
    assert.equal(recOwned.primary?.isOptimalLabel, '含未核实内容');
  }
});

test('mergeDlcBatchIntoGame revokes nested wrapper includes on conflict and preserves unresolved DLCs across batches', () => {
  const nowIso = '2026-12-27T01:00:00Z';
  const base = buildDynamicGameRecord({
    appId: 201,
    name: 'Wrapper Conflict Game',
    region: 'CN',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/201/header.jpg',
    packages: [
      { id: 601, name: 'Wrapper Conflict Game', currency: 'CNY', priceMinor: 10000, initialPriceMinor: 10000, discountPercent: 0, apps: [{ id: 201, name: 'Wrapper Conflict Game' }] },
      { id: 602, name: 'Wrapper Conflict Game Season Pass', currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, apps: [{ id: 202, name: 'Season Pass' }, { id: 203, name: 'Episode Bad' }, { id: 204, name: 'Module Good' }] },
    ],
    bundles: [],
    allDlcIds: [202, 203, 204, 205],
    loadedDlcs: [],
    nowIso,
  });

  // Before conflict: wrapper inferred [203, 204], containsStory=true from 'Episode Bad'
  assert.deepEqual(base.entitlements.find((e) => e.id === 'app/202')?.includes?.sort(), ['app/203', 'app/204']);
  assert.equal(base.entitlements.find((e) => e.id === 'app/202')?.containsStory, true);

  // Batch returns 203 as wrong-parent 888 and 204 as valid gameplay DLC; 205 is unreturned!
  let cur = mergeDlcBatchIntoGame(
    base,
    [
      { appid: 203, name: 'Episode Bad', type: 'dlc', parentAppId: 888, isFree: false, currency: null, priceMinor: null, initialPriceMinor: null, discountPercent: 0, packages: [] },
      { appid: 204, name: 'Module Good', type: 'dlc', parentAppId: 201, isFree: false, currency: 'CNY', priceMinor: 2000, initialPriceMinor: 2000, discountPercent: 0, packages: [604] },
    ],
    'CN',
    '2026-12-27T01:05:00Z',
  );
  cur = recordUnresolvedDlcIds(cur, [205], 'CN', false);

  const wrapper = cur.entitlements.find((e) => e.id === 'app/202');
  assert.deepEqual(wrapper?.includes, ['app/204'], 'conflicting 203 must be revoked from wrapper includes');
  assert.equal(wrapper?.containsStory, undefined, 'containsStory inferred only from conflicting 203 must be revoked');
  assert.equal(wrapper?.isIncomplete, true);
  assert.ok(!resolveEffectiveOwned(cur, ['app/202']).effectiveIds.includes('app/203'));
  assert.deepEqual(cur.deferredDlcIds, [202]);
  assert.deepEqual(cur.unresolvedDlcIds, [205]);
  assert.equal(cur.dataTrust, 'partial');
  assert.ok(cur.unknownContents?.some((u) => u.includes('205')));

  // Subsequent batch resolving 202 must NOT clear unresolved 205
  cur = mergeDlcBatchIntoGame(
    cur,
    [{ appid: 202, name: 'Season Pass', type: 'dlc', parentAppId: 201, isFree: false, currency: 'CNY', priceMinor: 5000, initialPriceMinor: 5000, discountPercent: 0, packages: [602] }],
    'CN',
    '2026-12-27T01:06:00Z',
  );
  assert.deepEqual(cur.deferredDlcIds, []);
  assert.deepEqual(cur.unresolvedDlcIds, [205]);
  assert.equal(cur.dataTrust, 'partial');

  // Manual retry succeeds and returns 205 -> clears unresolvedDlcIds
  cur = mergeDlcBatchIntoGame(
    cur,
    [{ appid: 205, name: 'Recovered DLC', type: 'dlc', parentAppId: 201, isFree: false, currency: 'CNY', priceMinor: 1500, initialPriceMinor: 1500, discountPercent: 0, packages: [605] }],
    'CN',
    '2026-12-27T01:07:00Z',
  );
  assert.deepEqual(cur.unresolvedDlcIds, []);
  // Still partial because of proven conflict on 203!
  assert.equal(cur.dataTrust, 'partial');
});

test('audit-cache-100.mjs tracks rejected ownership supplements even with clean cache and flags legacy missing fields', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'steam-audit-rej-own-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const suppDir = path.join(tmpRoot, 'supp');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.mkdir(suppDir, { recursive: true });

  try {
    // Clean single-base game with NO loadedDlcs, but supplement contains wrong_parent and not_dlc for its allDlcIds
    await fs.writeFile(
      path.join(cacheDir, '6001.json'),
      JSON.stringify({
        appId: 6001,
        name: 'Clean Cache Rejected Supp',
        region: 'CN',
        capturedAt: '2026-12-27T02:00:00Z',
        packages: [
          { id: 60010, name: 'Clean Cache Rejected Supp', currency: 'CNY', priceMinor: 8800, initialPriceMinor: 8800, discountPercent: 0, apps: [{ id: 6001, name: 'Clean Cache Rejected Supp' }] },
        ],
        bundles: [],
        allDlcIds: [6101, 6102],
        loadedDlcs: [],
      }),
    );
    // Legacy snapshot whose loadedDlc omits type and fullgame -> MUST NOT be treated as verified same-parent
    await fs.writeFile(
      path.join(cacheDir, '6002.json'),
      JSON.stringify({
        appId: 6002,
        name: 'Legacy Missing Fields Game',
        region: 'CN',
        capturedAt: '2026-12-27T02:00:00Z',
        packages: [
          { id: 60020, name: 'Legacy Missing Fields Game', currency: 'CNY', priceMinor: 8800, initialPriceMinor: 8800, discountPercent: 0, apps: [{ id: 6002, name: 'Legacy Missing Fields Game' }] },
        ],
        bundles: [],
        allDlcIds: [6201],
        loadedDlcs: [
          { appid: 6201, name: 'Old DLC Without Parent', isFree: false, currency: 'CNY', priceMinor: 2000, initialPriceMinor: 2000, discountPercent: 0, packages: [62010] },
        ],
      }),
    );

    await fs.writeFile(
      path.join(suppDir, '6101.json'),
      JSON.stringify({
        id: 6101, appId: 6001, at: '2026-12-27T02:01:00Z', success: true, type: 'dlc',
        fullgame: { appid: '999600' }, name: 'Wrong Parent Supp', is_free: false, packages: [61010],
        price_overview: { currency: 'CNY', initial: 3000, final: 3000, discount_percent: 0 },
      }),
    );
    await fs.writeFile(
      path.join(suppDir, '6102.json'),
      JSON.stringify({
        id: 6102, appId: 6001, at: '2026-12-27T02:01:00Z', success: true, type: 'game',
        fullgame: { appid: '6001' }, name: 'Not DLC Supp', is_free: false, packages: [61020],
      }),
    );

    const { stdout } = await execFileAsync(process.execPath, [
      'scripts/audit-cache-100.mjs',
      cacheDir,
      '--region=CN',
      `--supplement=${suppDir}`,
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.totals.consistencyAlertCount, 0);
    assert.deepEqual(report.groupings.withUnverifiedDlcOwnership.sort((a, b) => a - b), [6001, 6002]);
    assert.deepEqual(report.groupings.withProvenDlcConflicts, [6001]);
    assert.deepEqual(report.groupings.withRejectedOwnershipSupplement, [6001]);
    assert.deepEqual(report.groupings.withLegacyMissingDlcOwnershipFields, [6002]);
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementCount, 2);
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementByReason.wrong_parent, 1);
    assert.equal(report.totals.unverifiedOwnershipStats.rejectedOwnershipSupplementByReason.not_dlc, 1);
    assert.equal(report.totals.unverifiedOwnershipStats.legacyMissingFieldDlcCount, 1);

    const g1 = report.games.find((g) => g.appId === 6001);
    assert.equal(g1.auditStatus, 'insufficient_data');
    assert.equal(g1.supplementSummary.mergedFromSupplementCount, 0, 'rejected records must never enter same-parent solver');
    assert.equal(g1.evidenceGaps.unverifiedOwnershipSupplementRejects.length, 2);

    const g2 = report.games.find((g) => g.appId === 6002);
    assert.equal(g2.auditStatus, 'insufficient_data');
    assert.equal(g2.evidenceGaps.hasProvenDlcConflict, false, 'missing fields must be distinguished from proven conflict');
    assert.equal(g2.evidenceGaps.legacyMissingOwnershipFieldDlcs.length, 1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
