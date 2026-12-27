// Standalone offline cache audit script (READ-ONLY).
// Directly imports compiled production dist-qa artifacts; zero network calls, zero cache/input writes.
// Usage:
//   npm run build:solver
//   node scripts/audit-cache-100.mjs <cacheDir> [--region=CN|US] [--supplement=<supplementDir>]
//
// Outputs machine-readable JSON to stdout. Diagnostics/usage errors go to stderr.
// NOTE: Solver self-consistency is NOT Steam store correctness, human verification, or real checkout.
// Exit codes:
//   0 = completed with zero consistency alerts (insufficient/mixed/estimated/single-base games are classified honestly)
//   1 = invalid arguments or unreadable cache/supplement directory
//   2 = one or more consistency alerts detected
import fs from 'node:fs';
import path from 'node:path';
import { buildDynamicGameRecord, mergeDlcBatchIntoGame } from '../dist-qa/lib/steamParser.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';

const UNVERIFIED_DLC_PARENT_LABELS = new Set([
  'Steam DLC 归属待核验',
  'Steam DLC 归属冲突（错父）',
  'Steam DLC 归属冲突（非 DLC）',
]);
const PROVEN_CONFLICT_LABELS = new Set([
  'Steam DLC 归属冲突（错父）',
  'Steam DLC 归属冲突（非 DLC）',
]);
const OWNERSHIP_REJECT_REASONS = new Set([
  'wrong_parent',
  'not_dlc',
  'missing_parent',
  'not_in_all_dlc_ids',
]);
const PROVEN_CONFLICT_REJECT_REASONS = new Set(['wrong_parent', 'not_dlc']);

const GOALS = ['story', 'playable', 'all_dlc'];
const REGION_CURRENCY = { CN: 'CNY', US: 'USD' };

const isValidSteamId = (n) =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;

function parsePositiveIdLoose(v) {
  if (typeof v === 'number') return isValidSteamId(v) ? v : null;
  if (typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v.trim())) {
    const n = Number(v.trim());
    return isValidSteamId(n) ? n : null;
  }
  return null;
}

function parseArgs(argv) {
  let cacheDir = null;
  let supplementDir = null;
  let region = 'CN';
  for (const arg of argv) {
    if (arg.startsWith('--region=')) {
      region = arg.slice('--region='.length).trim().toUpperCase();
    } else if (arg.startsWith('--supplement=')) {
      supplementDir = arg.slice('--supplement='.length).trim();
    } else if (arg.startsWith('--dir=')) {
      cacheDir = arg.slice('--dir='.length).trim();
    } else if (arg.startsWith('--cache=')) {
      cacheDir = arg.slice('--cache='.length).trim();
    } else if (!arg.startsWith('--') && !cacheDir) {
      cacheDir = arg.trim();
    }
  }
  return { cacheDir, supplementDir, region };
}

function collectJsonFiles(dirPath) {
  const out = [];
  const walk = (cur) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) {
        out.push(full);
      }
    }
  };
  walk(dirPath);
  return out;
}

function isSnapshotObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (!isValidSteamId(obj.appId)) return false;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return false;
  return (
    Array.isArray(obj.packages) ||
    Array.isArray(obj.bundles) ||
    Array.isArray(obj.allDlcIds) ||
    Array.isArray(obj.loadedDlcs)
  );
}

function parseTimestampIso(raw) {
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return { iso: new Date(ms).toISOString(), ms, valid: true };
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return { iso: new Date(raw).toISOString(), ms: raw, valid: true };
  }
  return { iso: null, ms: NaN, valid: false };
}

function extractUrlCc(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl);
    const cc = u.searchParams.get('cc');
    return cc ? cc.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}

function stripHtmlShort(s) {
  if (typeof s !== 'string') return undefined;
  const cleaned = s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 320) : undefined;
}

function loadSupplementDir(supplementDir, targetRegion) {
  const expectedCur = REGION_CURRENCY[targetRegion];
  const files = collectJsonFiles(supplementDir);
  const byAppId = new Map();
  const rejected = [];
  const rejectedByReason = {};
  const seenKey = new Set();
  let acceptedRawCount = 0;

  const reject = (relFile, reason, detail = {}) => {
    rejectedByReason[reason] = (rejectedByReason[reason] ?? 0) + 1;
    rejected.push({ file: relFile, reason, ...detail });
  };

  for (const filePath of files) {
    const relFile = path.relative(supplementDir, filePath);
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      reject(relFile, 'invalid_json', { message: err.message });
      continue;
    }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      reject(relFile, 'invalid_json', { message: 'not an object' });
      continue;
    }

    const id = parsePositiveIdLoose(rec.id);
    const appId = parsePositiveIdLoose(rec.appId);
    if (!id || !appId) {
      reject(relFile, 'invalid_ids', { id: rec.id ?? null, appId: rec.appId ?? null });
      continue;
    }

    const stem = path.basename(filePath, path.extname(filePath));
    if (/^\d+$/.test(stem) && Number(stem) !== id) {
      reject(relFile, 'filename_id_mismatch', { id, appId, filenameStem: stem });
      continue;
    }

    const ts = parseTimestampIso(rec.at);
    if (!ts.valid) {
      reject(relFile, 'invalid_timestamp', { id, appId, at: rec.at ?? null });
      continue;
    }

    if (rec.success !== true) {
      reject(relFile, 'success_false', { id, appId });
      continue;
    }

    const recType = typeof rec.type === 'string' ? rec.type.trim().toLowerCase() : '';
    if (recType !== 'dlc') {
      reject(relFile, 'not_dlc', { id, appId, type: recType || null });
      continue;
    }

    const parentId = parsePositiveIdLoose(rec.fullgame?.appid);
    if (!parentId) {
      reject(relFile, 'missing_parent', { id, appId });
      continue;
    }
    if (parentId !== appId) {
      reject(relFile, 'wrong_parent', { id, appId, fullgameAppId: parentId });
      continue;
    }

    const urlCc = extractUrlCc(rec.url);
    if (urlCc && urlCc !== targetRegion) {
      reject(relFile, 'region_mismatch', { id, appId, urlCc });
      continue;
    }

    if (typeof rec.name !== 'string' || !rec.name.trim()) {
      reject(relFile, 'invalid_name', { id, appId });
      continue;
    }

    const isFree = rec.is_free === true;
    const po = rec.price_overview;
    let currency = null;
    let priceMinor = null;
    let initialPriceMinor = null;
    let discountPercent = 0;
    let priceStatus = 'unpriced';

    if (isFree) {
      priceStatus = 'free';
    } else if (po && typeof po === 'object' && !Array.isArray(po)) {
      const poCur = typeof po.currency === 'string' ? po.currency.trim().toUpperCase() : '';
      if (poCur && poCur !== expectedCur) {
        reject(relFile, 'currency_mismatch', { id, appId, currency: poCur, expectedCur });
        continue;
      }
      if (
        poCur === expectedCur &&
        typeof po.final === 'number' &&
        Number.isSafeInteger(po.final) &&
        po.final > 0
      ) {
        currency = expectedCur;
        priceMinor = po.final;
        initialPriceMinor =
          typeof po.initial === 'number' && Number.isSafeInteger(po.initial) && po.initial >= po.final
            ? po.initial
            : null;
        discountPercent =
          typeof po.discount_percent === 'number' &&
          Number.isFinite(po.discount_percent) &&
          po.discount_percent >= 0 &&
          po.discount_percent <= 100
            ? po.discount_percent
            : 0;
        priceStatus = 'priced';
      } else {
        // final === 0 with is_free=false, negative, or missing -> strictly remain unknown (never 0)
        priceStatus = 'unpriced_invalid_or_zero';
      }
    }

    const dedupeKey = `${appId}:${id}`;
    if (seenKey.has(dedupeKey)) {
      reject(relFile, 'duplicate_supplement_id', { id, appId });
      continue;
    }
    seenKey.add(dedupeKey);

    const packages = Array.isArray(rec.packages)
      ? [...new Set(rec.packages.map(parsePositiveIdLoose).filter((n) => n !== null))]
      : [];

    const entry = {
      file: relFile,
      appId,
      atIso: ts.iso,
      atMs: ts.ms,
      priceStatus,
      dlcInfo: {
        appid: id,
        name: rec.name.trim(),
        shortDescription: stripHtmlShort(rec.short_description),
        isFree,
        currency,
        priceMinor,
        initialPriceMinor,
        discountPercent,
        packages,
      },
    };
    if (!byAppId.has(appId)) byAppId.set(appId, []);
    byAppId.get(appId).push(entry);
    acceptedRawCount++;
  }

  return {
    totalFiles: files.length,
    acceptedRawCount,
    byAppId,
    rejected,
    rejectedByReason,
  };
}

function deriveNoPlanReasons(game, region, ownedIds, report, expiredOfferIds) {
  const reasons = new Set();
  const ownedSet = new Set(ownedIds);

  if (report.unpricedTargetIds.length > 0) reasons.add('unpriced_targets');
  for (const w of report.warnings) {
    reasons.add(w.reason);
  }
  if ((game.deferredDlcIds?.length ?? 0) > 0) reasons.add('deferred_dlcs');
  if (game.offers.some((o) => o.entityKind === 'sub' && o.grants.length === 0)) {
    reasons.add('empty_apps_packages');
  }
  if (expiredOfferIds.length > 0) reasons.add('expired_at_replay');

  const missingSet = new Set(report.missingIds);
  for (const offer of game.offers) {
    const grantIds = offer.grants.map((g) => g.entitlementId);
    if (!grantIds.some((id) => missingSet.has(id))) continue;
    const snap = offer.prices[region];
    if (!snap || snap.priceMinor === null || !snap.purchasable) continue;
    if (offer.offerKind === 'together' && grantIds.some((id) => ownedSet.has(id))) {
      reasons.add('blocked_together_partial_owned');
    }
    if (offer.requires.some((reqId) => !ownedSet.has(reqId))) {
      reasons.add('unmet_requires');
    }
  }

  if (reasons.size === 0) reasons.add('unknown_no_path');
  return [...reasons].sort();
}

function auditGameSnapshot(filePath, cacheDir, snap, targetRegion, supplementIndex) {
  const region = targetRegion;
  const hasSnapCapturedAtField = snap.capturedAt !== undefined && snap.capturedAt !== null && snap.capturedAt !== '';
  const parsedSnapTs = parseTimestampIso(snap.capturedAt);
  const capturedAtMissing = !hasSnapCapturedAtField;
  const capturedAtInvalid = hasSnapCapturedAtField && !parsedSnapTs.valid;

  const hasCollectionEndedField =
    snap.collectionEnded !== undefined && snap.collectionEnded !== null && snap.collectionEnded !== '';
  const parsedCollectionEnded = hasCollectionEndedField ? parseTimestampIso(snap.collectionEnded) : null;
  const collectionEndedInvalid = Boolean(hasCollectionEndedField && !parsedCollectionEnded?.valid);

  const rawCoverage = typeof snap.coverage === 'string' && snap.coverage.trim() ? snap.coverage.trim() : null;
  const isPartialSource = Boolean(
    rawCoverage &&
      /(only|no\s+html|no\s+bundle|without\s+html|partial|incomplete|api\s+packages\s+only)/i.test(rawCoverage),
  );

  const rawAllDlcIds = Array.isArray(snap.allDlcIds) ? snap.allDlcIds : [];
  const rawPackages = Array.isArray(snap.packages) ? snap.packages : [];
  const rawLoadedDlcs = Array.isArray(snap.loadedDlcs) ? snap.loadedDlcs : [];

  const anyItemHasCapturedAt =
    rawPackages.some((p) => p && typeof p === 'object' && p.capturedAt !== undefined && p.capturedAt !== null && p.capturedAt !== '') ||
    rawLoadedDlcs.some((d) => d && typeof d === 'object' && d.capturedAt !== undefined && d.capturedAt !== null && d.capturedAt !== '');

  const missingItemTimestamps = [];
  const invalidItemTimestamps = [];
  const evidenceTimestampsMs = [];

  if (parsedSnapTs.valid) evidenceTimestampsMs.push(parsedSnapTs.ms);
  if (parsedCollectionEnded?.valid) evidenceTimestampsMs.push(parsedCollectionEnded.ms);

  const normalizedPackages = rawPackages.map((pkg) => {
    if (!pkg || typeof pkg !== 'object') return pkg;
    const rawTs = pkg.capturedAt;
    const hasField = rawTs !== undefined && rawTs !== null && rawTs !== '';
    if (hasField) {
      const pts = parseTimestampIso(rawTs);
      if (pts.valid) {
        evidenceTimestampsMs.push(pts.ms);
        return { ...pkg, capturedAt: pts.iso };
      }
      invalidItemTimestamps.push({ kind: 'package', id: pkg.id ?? null, value: rawTs });
      return { ...pkg, capturedAt: undefined };
    }
    if (anyItemHasCapturedAt) {
      missingItemTimestamps.push({ kind: 'package', id: pkg.id ?? null });
    }
    return { ...pkg, capturedAt: undefined };
  });

  const legacyMissingOwnershipFieldDlcs = [];
  const normalizedLoadedDlcs = rawLoadedDlcs.map((dlc) => {
    if (!dlc || typeof dlc !== 'object') return dlc;
    const hasType = dlc.type !== undefined;
    const normType = hasType ? (typeof dlc.type === 'string' ? dlc.type.trim().toLowerCase() : '') : undefined;
    const hasParentField = dlc.parentAppId !== undefined || dlc.fullgame !== undefined;
    const normParent = hasParentField
      ? parsePositiveIdLoose(dlc.parentAppId ?? dlc.fullgame?.appid)
      : undefined;

    const missingFields = [];
    if (!hasType || !normType) missingFields.push('type');
    if (!hasParentField) missingFields.push('parentAppId');
    if (missingFields.length > 0) {
      legacyMissingOwnershipFieldDlcs.push({
        id: isValidSteamId(dlc.appid) ? dlc.appid : null,
        name: typeof dlc.name === 'string' ? dlc.name : null,
        missingFields,
        reason: 'missing_ownership_fields_in_snapshot',
      });
    }

    const rawTs = dlc.capturedAt;
    const hasField = rawTs !== undefined && rawTs !== null && rawTs !== '';
    let capturedAt;
    if (hasField) {
      const pts = parseTimestampIso(rawTs);
      if (pts.valid) {
        evidenceTimestampsMs.push(pts.ms);
        capturedAt = pts.iso;
      } else {
        invalidItemTimestamps.push({ kind: 'dlc', id: dlc.appid ?? null, value: rawTs });
      }
    } else if (anyItemHasCapturedAt) {
      missingItemTimestamps.push({ kind: 'dlc', id: dlc.appid ?? null });
    }

    return {
      ...dlc,
      ...(hasType ? { type: normType } : {}),
      ...(hasParentField ? { parentAppId: normParent } : {}),
      ...(capturedAt ? { capturedAt } : { capturedAt: undefined }),
    };
  });

  const earliestValidBeforeSuppMs =
    evidenceTimestampsMs.length > 0 ? Math.min(...evidenceTimestampsMs) : NaN;
  const baseIso = parsedSnapTs.valid
    ? parsedSnapTs.iso
    : Number.isFinite(earliestValidBeforeSuppMs)
      ? new Date(earliestValidBeforeSuppMs).toISOString()
      : new Date().toISOString();

  const hasTimestampIssue =
    capturedAtMissing ||
    capturedAtInvalid ||
    collectionEndedInvalid ||
    missingItemTimestamps.length > 0 ||
    invalidItemTimestamps.length > 0;

  const loadedDlcIdSet = new Set(normalizedLoadedDlcs.map((d) => d?.appid).filter(isValidSteamId));
  const allDlcIdSet = new Set(rawAllDlcIds.filter(isValidSteamId));

  let game = buildDynamicGameRecord({
    appId: snap.appId,
    name: snap.name,
    region,
    headerImage:
      typeof snap.headerImage === 'string' && snap.headerImage
        ? snap.headerImage
        : `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${snap.appId}/header.jpg`,
    shortDescription: typeof snap.shortDescription === 'string' ? snap.shortDescription : undefined,
    developers: Array.isArray(snap.developers) ? snap.developers : undefined,
    publishers: Array.isArray(snap.publishers) ? snap.publishers : undefined,
    releaseDate: typeof snap.releaseDate === 'string' ? snap.releaseDate : undefined,
    isFreeApp: Boolean(snap.isFreeApp ?? snap.isFree),
    hasDemo: Boolean(snap.hasDemo),
    packages: normalizedPackages,
    bundles: Array.isArray(snap.bundles) ? snap.bundles : [],
    allDlcIds: rawAllDlcIds,
    loadedDlcs: normalizedLoadedDlcs,
    nowIso: baseIso,
  });

  // Track supplement merging using production mergeDlcBatchIntoGame grouped by each DLC's REAL `at`
  const gameSuppEntries = supplementIndex ? supplementIndex.byAppId.get(snap.appId) ?? [] : [];
  const suppRejectedForGame = [];
  const suppRejectedByReason = {};
  const addGameSuppReject = (item, reason) => {
    suppRejectedByReason[reason] = (suppRejectedByReason[reason] ?? 0) + 1;
    suppRejectedForGame.push({ id: item.dlcInfo.appid, file: item.file, reason });
  };

  let reusedFromCacheCount = 0;
  let mergedFromSupplementCount = 0;
  let mergedPricedCount = 0;
  let mergedFreeCount = 0;
  let mergedUnpricedCount = 0;

  const byAtIso = new Map();
  for (const item of gameSuppEntries) {
    const dlcId = item.dlcInfo.appid;
    if (!allDlcIdSet.has(dlcId)) {
      addGameSuppReject(item, 'not_in_all_dlc_ids');
      continue;
    }
    if (loadedDlcIdSet.has(dlcId)) {
      // Reuse original cache loadedDlcs — never refresh original quote timestamp
      reusedFromCacheCount++;
      continue;
    }
    if (!byAtIso.has(item.atIso)) byAtIso.set(item.atIso, []);
    byAtIso.get(item.atIso).push(item);
  }

  const sortedAtGroups = [...byAtIso.entries()].sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
  for (const [atIso, items] of sortedAtGroups) {
    const batch = items.map((x) => ({
      ...x.dlcInfo,
      type: 'dlc',
      parentAppId: snap.appId,
      capturedAt: atIso,
    }));
    game = mergeDlcBatchIntoGame(game, batch, region, atIso);
    evidenceTimestampsMs.push(Date.parse(atIso));
    mergedFromSupplementCount += items.length;
    for (const x of items) {
      if (x.priceStatus === 'priced') mergedPricedCount++;
      else if (x.priceStatus === 'free') mergedFreeCount++;
      else mergedUnpricedCount++;
    }
  }

  const latestEvidenceMs =
    evidenceTimestampsMs.length > 0 ? Math.max(...evidenceTimestampsMs) : Date.parse(baseIso);
  const earliestEvidenceMs =
    evidenceTimestampsMs.length > 0 ? Math.min(...evidenceTimestampsMs) : Date.parse(baseIso);
  const replayNowMs = latestEvidenceMs + 1000;
  const hasMixedTimestamps = earliestEvidenceMs !== latestEvidenceMs;

  const expiredOfferIdsAtReplay = game.offers
    .filter((o) => {
      const s = o.prices[region];
      if (!s?.validUntil) return false;
      const vm = Date.parse(s.validUntil);
      return Number.isFinite(vm) && replayNowMs > vm;
    })
    .map((o) => o.id);

  // Build per-game missing DLC details with exact reason from supplement rejections
  const gameGlobalRejects = supplementIndex
    ? supplementIndex.rejected.filter((r) => r.appId === snap.appId)
    : [];
  const rejectReasonByDlcId = new Map();
  for (const r of [...gameGlobalRejects, ...suppRejectedForGame]) {
    const rid = r.id;
    if (isValidSteamId(rid) && !rejectReasonByDlcId.has(rid)) {
      rejectReasonByDlcId.set(rid, r.reason);
    }
  }

  const deferredDlcIds = game.deferredDlcIds ?? [];
  const missingDlcDetails = deferredDlcIds.map((id) => ({
    id,
    reason: rejectReasonByDlcId.get(id) ?? (supplementIndex ? 'not_in_supplement' : 'not_loaded_in_cache'),
  }));

  const offerById = new Map(game.offers.map((o) => [o.id, o]));
  const emptyAppsPackages = game.offers
    .filter((o) => o.entityKind === 'sub' && o.grants.length === 0)
    .map((o) => ({ id: o.id, nameZh: o.nameZh, priceMinor: o.prices[region]?.priceMinor ?? null }));

  const incompleteOffers = game.offers
    .filter((o) => Boolean(o.contentsIncomplete))
    .map((o) => ({ id: o.id, nameZh: o.nameZh, entityKind: o.entityKind, editionTier: o.editionTier ?? null, grantsCount: o.grants.length }));

  const unpricedBundles = game.offers
    .filter((o) => o.entityKind === 'bundle' && (o.prices[region]?.priceMinor ?? null) === null)
    .map((o) => ({ id: o.id, nameZh: o.nameZh, conditionNote: o.prices[region]?.conditionNote ?? null }));

  const unpricedPackages = game.offers
    .filter((o) => o.entityKind === 'sub' && (o.prices[region]?.priceMinor ?? null) === null)
    .map((o) => ({ id: o.id, nameZh: o.nameZh, conditionNote: o.prices[region]?.conditionNote ?? null }));

  const unverifiedPatchOffers = game.offers
    .filter((o) => o.grants.some((g) => !g.evidence.humanVerified && g.evidence.sourceLabel.includes('待人工核验补丁')))
    .map((o) => ({ id: o.id, nameZh: o.nameZh, editionTier: o.editionTier ?? null }));

  const unverifiedOwnershipEntIds = new Set(
    game.entitlements
      .filter((e) => UNVERIFIED_DLC_PARENT_LABELS.has(e.evidence?.sourceLabel ?? ''))
      .map((e) => e.id),
  );
  const unverifiedOwnershipDlcs = game.entitlements
    .filter((e) => unverifiedOwnershipEntIds.has(e.id))
    .map((e) => ({
      id: e.id,
      appId: e.appId ?? null,
      nameZh: e.nameZh,
      parentAppId: e.parentAppId ?? null,
      sourceLabel: e.evidence?.sourceLabel ?? '',
      isProvenConflict: PROVEN_CONFLICT_LABELS.has(e.evidence?.sourceLabel ?? ''),
      reason: e.shortDesc ?? '父归属未确认',
    }));
  const unverifiedOwnershipSupplementRejects = [...gameGlobalRejects, ...suppRejectedForGame]
    .filter((r) => OWNERSHIP_REJECT_REASONS.has(r.reason))
    .map((r) => ({
      id: isValidSteamId(r.id) ? r.id : null,
      file: r.file,
      reason: r.reason,
      isProvenConflict: PROVEN_CONFLICT_REJECT_REASONS.has(r.reason),
      ...(r.fullgameAppId !== undefined ? { fullgameAppId: r.fullgameAppId } : {}),
      ...(r.type !== undefined ? { type: r.type } : {}),
    }));
  const hasProvenDlcConflict =
    unverifiedOwnershipDlcs.some((d) => d.isProvenConflict) ||
    unverifiedOwnershipSupplementRejects.some((r) => r.isProvenConflict);
  const hasUnverifiedDlcOwnership =
    unverifiedOwnershipDlcs.length > 0 ||
    unverifiedOwnershipSupplementRejects.length > 0 ||
    legacyMissingOwnershipFieldDlcs.length > 0;
  const unverifiedDlcOfferedAsSameParent = game.offers
    .filter(
      (o) =>
        o.entityKind !== 'bundle' &&
        o.requires.includes(game.baseEntitlementId) &&
        o.grants.some((g) => unverifiedOwnershipEntIds.has(g.entitlementId)),
    )
    .map((o) => o.id);

  const selfContradictoryOffers = game.offers
    .filter((o) => {
      const grantSet = new Set(o.grants.map((g) => g.entitlementId));
      return o.requires.some((req) => grantSet.has(req));
    })
    .map((o) => o.id);

  const subtotalBundleOffers = game.offers
    .filter((o) => {
      const snapPrice = o.prices[region];
      if (o.entityKind !== 'bundle' || !snapPrice?.completeItems) return false;
      const covered = new Set();
      for (const ci of snapPrice.completeItems) {
        for (const id of ci.entitlementIds ?? []) covered.add(id);
      }
      return o.grants.some((g) => !covered.has(g.entitlementId));
    })
    .map((o) => o.id);

  const unpricedImportantDlcs = game.entitlements
    .filter((ent) => {
      if (ent.isCrossGame || ent.isFree) return false;
      if (ent.category !== 'story' && ent.category !== 'season_pass' && ent.category !== 'gameplay') return false;
      const coveredByPriced = game.offers.some((o) => {
        const s = o.prices[region];
        return Boolean(s && s.priceMinor !== null && s.purchasable && !o.contentsIncomplete && o.grants.some((g) => g.entitlementId === ent.id));
      });
      const coveredByWrapper = game.entitlements.some((w) => {
        if (!w.includes?.includes(ent.id)) return false;
        return game.offers.some((o) => {
          const s = o.prices[region];
          return Boolean(s && s.priceMinor !== null && s.purchasable && !o.contentsIncomplete && o.grants.some((g) => g.entitlementId === w.id));
        });
      });
      return !coveredByPriced && !coveredByWrapper;
    })
    .map((e) => ({ id: e.id, nameZh: e.nameZh, category: e.category }));

  const entitlementCounts = {
    base: 0,
    story: 0,
    gameplay: 0,
    cosmetic: 0,
    audio_art: 0,
    consumable: 0,
    season_pass: 0,
    unknown: 0,
  };
  let crossGameCount = 0;
  const inferredWrapperIds = [];
  for (const e of game.entitlements) {
    if (e.isCrossGame) {
      crossGameCount++;
      continue;
    }
    entitlementCounts[e.category] = (entitlementCounts[e.category] ?? 0) + 1;
    if (e.includes?.length) inferredWrapperIds.push(e.id);
  }

  const presets = game.offers
    .filter((o) => Boolean(o.isEditionPreset))
    .map((o) => ({
      id: o.id,
      nameZh: o.nameZh,
      editionTier: o.editionTier ?? null,
      contentsIncomplete: Boolean(o.contentsIncomplete),
      priceMinor: o.prices[region]?.priceMinor ?? null,
      grantIds: o.grants.map((g) => g.entitlementId),
    }));

  const ownedStates = [
    { key: 'unowned', ownedIds: [] },
    ...presets.map((p) => ({ key: `preset:${p.id}`, ownedIds: p.grantIds })),
  ];

  const scenarios = [];
  const consistencyAlerts = [];
  for (const id of selfContradictoryOffers) {
    consistencyAlerts.push(`self_contradictory_offer:${id}`);
  }
  for (const id of subtotalBundleOffers) {
    consistencyAlerts.push(`subtotal_bundle_offer:${id}`);
  }
  for (const id of unverifiedDlcOfferedAsSameParent) {
    consistencyAlerts.push(`unverified_dlc_offered_as_same_parent:${id}`);
  }

  for (const state of ownedStates) {
    for (const goal of GOALS) {
      const targetIds = getGoalTargetIds(game, goal, []);
      const report = buildRecommendation(game, region, state.ownedIds, targetIds, {}, replayNowMs);
      const isPartial = game.dataTrust === 'partial' || report.hasIncompleteCoverage;

      const claimsVerifiedLowestWithPartial = Boolean(
        report.primary?.isOptimalLabel?.includes('已核实方案中最低') && isPartial,
      );
      const claimsFullyOwnedWithPartial = Boolean(
        report.alreadySatisfied && report.primary?.isOptimalLabel === '已拥有目标内容' && isPartial,
      );
      const primaryUsesEmptyGrantOffer = Boolean(
        report.primary?.offerIds?.some((oid) => (offerById.get(oid)?.grants.length ?? 0) === 0),
      );
      const primaryUsesUnpricedOffer = Boolean(
        report.primary?.offerIds?.some((oid) => (offerById.get(oid)?.prices[region]?.priceMinor ?? null) === null),
      );
      const canVerifyExactSum = Boolean(
        report.primary &&
          !report.primary.usesEstimatedPrice &&
          report.primary.offerIds.every((oid) => offerById.get(oid)?.offerKind !== 'complete'),
      );
      const primaryMatchesPaidSum = !canVerifyExactSum
        ? true
        : report.primary.offerIds.reduce(
            (acc, oid) => acc + (offerById.get(oid)?.prices[region]?.priceMinor ?? 0),
            0,
          ) === report.primary.totalMinor;

      if (claimsVerifiedLowestWithPartial) consistencyAlerts.push(`verified_lowest_with_partial:${state.key}:${goal}`);
      if (claimsFullyOwnedWithPartial) consistencyAlerts.push(`fully_owned_with_partial:${state.key}:${goal}`);
      if (primaryUsesEmptyGrantOffer) consistencyAlerts.push(`empty_grant_in_primary:${state.key}:${goal}`);
      if (primaryUsesUnpricedOffer) consistencyAlerts.push(`unpriced_in_primary:${state.key}:${goal}`);
      if (!primaryMatchesPaidSum) consistencyAlerts.push(`sum_mismatch:${state.key}:${goal}`);

      const noPlanReasons =
        report.primary === null
          ? deriveNoPlanReasons(game, region, state.ownedIds, report, expiredOfferIdsAtReplay)
          : [];

      scenarios.push({
        ownedState: state.key,
        goal,
        targetCount: targetIds.length,
        missingCount: report.missingIds.length,
        alreadySatisfied: report.alreadySatisfied,
        onlyFreeMissing: report.onlyFreeMissing,
        hasIncompleteCoverage: report.hasIncompleteCoverage,
        usesEstimatedPrice: Boolean(report.primary?.usesEstimatedPrice),
        primary: report.primary
          ? {
              offerIds: report.primary.offerIds,
              totalMinor: report.primary.totalMinor,
              currency: report.primary.currency,
              label: report.primary.label,
              isOptimalLabel: report.primary.isOptimalLabel,
              exhaustive: report.primary.exhaustive,
              extraCount: report.primary.extraIds.length,
              duplicateCount: report.primary.duplicateIds.length,
            }
          : null,
        alternativeCount: report.alternatives.length,
        alternatives: report.alternatives.map((alt) => ({
          id: alt.id,
          offerIds: alt.offerIds,
          totalMinor: alt.totalMinor,
          currency: alt.currency,
          label: alt.label,
          isOptimalLabel: alt.isOptimalLabel,
          exhaustive: alt.exhaustive,
          usesEstimatedPrice: alt.usesEstimatedPrice,
          diffFromPrimaryMinor: alt.diffFromPrimaryMinor,
          extraCount: alt.extraIds.length,
          duplicateCount: alt.duplicateIds.length,
        })),
        warningReasons: [...new Set(report.warnings.map((w) => w.reason))].sort(),
        unpricedTargetIds: report.unpricedTargetIds,
        noPlanReasons,
      });
    }
  }

  const noPlanCount = scenarios.filter((s) => s.primary === null).length;
  const nonExhaustiveCount = scenarios.filter((s) => s.primary && s.primary.exhaustive === false).length;
  const totalDlcCount = game.totalDlcCount ?? 0;
  const loadedDlcCount = Math.max(0, totalDlcCount - deferredDlcIds.length);

  const hasBundles = game.offers.some((o) => o.entityKind === 'bundle');
  const hasMultiOfferDecision =
    game.offers.length >= 2 &&
    (hasBundles ||
      game.offers.some(
        (o) =>
          o.editionTier === 'deluxe' ||
          o.editionTier === 'partial' ||
          o.editionTier === 'upgrade' ||
          o.editionTier === 'collection',
      ) ||
      inferredWrapperIds.length > 0);
  const hasAnyNonBaseEnt = game.entitlements.some((e) => !e.isCrossGame && e.category !== 'base');
  const complexityTier = hasMultiOfferDecision
    ? 'multi_edition_or_bundle'
    : hasAnyNonBaseEnt || game.offers.length >= 2
      ? 'base_with_dlcs'
      : 'single_base_only';

  const hasInsufficientData =
    game.dataTrust === 'partial' ||
    capturedAtMissing ||
    hasTimestampIssue ||
    isPartialSource ||
    deferredDlcIds.length > 0 ||
    emptyAppsPackages.length > 0 ||
    unpricedBundles.length > 0 ||
    unpricedImportantDlcs.length > 0 ||
    unverifiedPatchOffers.length > 0 ||
    hasUnverifiedDlcOwnership ||
    noPlanCount > 0 ||
    nonExhaustiveCount > 0 ||
    expiredOfferIdsAtReplay.length > 0;

  const auditStatus =
    consistencyAlerts.length > 0
      ? 'fail_consistency'
      : hasInsufficientData
        ? 'insufficient_data'
        : hasMixedTimestamps
          ? 'mixed_timestamp_only'
          : game.dataTrust === 'estimated'
            ? 'estimated_only'
            : complexityTier === 'single_base_only'
              ? 'pass_single_base_offline'
              : 'pass_complex_offline';

  return {
    file: path.relative(cacheDir, filePath),
    appId: game.appId,
    name: game.nameZh,
    region,
    capturedAt: parsedSnapTs.valid ? parsedSnapTs.iso : null,
    capturedAtMissing,
    sourceCoverage: {
      coverage: rawCoverage,
      isPartialSource,
      reason: isPartialSource
        ? `来源仅涵盖部分公开接口（${rawCoverage}），不可视作离线完整`
        : null,
    },
    timeWindow: {
      snapshotCapturedAt: parsedSnapTs.valid ? parsedSnapTs.iso : null,
      collectionEnded: parsedCollectionEnded?.valid ? parsedCollectionEnded.iso : null,
      timestampMode: anyItemHasCapturedAt ? 'per_item' : 'single_snapshot',
      capturedAtInvalid,
      collectionEndedInvalid,
      missingItemTimestamps,
      invalidItemTimestamps,
      hasTimestampIssue,
      earliestEvidenceAt: new Date(earliestEvidenceMs).toISOString(),
      latestEvidenceAt: new Date(latestEvidenceMs).toISOString(),
      replayAt: new Date(replayNowMs).toISOString(),
      spanHours: Number(((latestEvidenceMs - earliestEvidenceMs) / 3600000).toFixed(2)),
      hasMixedTimestamps,
      hasExpiredAtReplay: expiredOfferIdsAtReplay.length > 0,
      expiredOfferIdsAtReplay,
    },
    auditStatus,
    dataTrust: game.dataTrust ?? 'partial',
    dlcCompleteness: {
      totalDlcCount,
      loadedDlcCount,
      deferredDlcCount: deferredDlcIds.length,
      dlcFullyLoaded: deferredDlcIds.length === 0,
      missingDlcDetails,
    },
    supplementSummary: supplementIndex
      ? {
          reusedFromCacheCount,
          mergedFromSupplementCount,
          mergedPricedCount,
          mergedFreeCount,
          mergedUnpricedCount,
          rejectedCount: suppRejectedForGame.length + gameGlobalRejects.length,
          rejectedByReason: suppRejectedByReason,
          rejectedItems: [...gameGlobalRejects, ...suppRejectedForGame],
        }
      : null,
    incompleteReason: game.incompleteReason ?? null,
    unknownContents: game.unknownContents ?? [],
    caveats: game.caveats,
    evidenceGaps: {
      emptyAppsPackages,
      incompleteOffers,
      unpricedBundles,
      unpricedPackages,
      unpricedImportantDlcs,
      unverifiedPatchOffers,
      unverifiedOwnershipDlcs,
      unverifiedOwnershipSupplementRejects,
      legacyMissingOwnershipFieldDlcs,
      hasProvenDlcConflict,
      hasUnverifiedDlcOwnership,
      selfContradictoryOffers,
      subtotalBundleOffers,
    },
    complexity: {
      complexityTier,
      offerCount: game.offers.length,
      subCount: game.offers.filter((o) => o.entityKind === 'sub').length,
      bundleCount: game.offers.filter((o) => o.entityKind === 'bundle').length,
      togetherBundleCount: game.offers.filter((o) => o.offerKind === 'together').length,
      completeBundleCount: game.offers.filter((o) => o.offerKind === 'complete').length,
      hasDemo: Boolean(game.hasDemo),
      hasPartialEdition: game.offers.some((o) => o.editionTier === 'partial'),
      hasUpgradePack: game.offers.some((o) => o.editionTier === 'upgrade'),
      hasDeluxeEdition: game.offers.some((o) => o.editionTier === 'deluxe'),
      hasCollectionOffer: game.offers.some((o) => o.editionTier === 'collection'),
      crossGameCount,
      entitlementCounts,
      inferredWrapperIds,
    },
    presets,
    restrictions: {
      requiresOffers: game.offers
        .filter((o) => o.requires.length > 0)
        .map((o) => ({ id: o.id, nameZh: o.nameZh, editionTier: o.editionTier ?? null, requires: o.requires })),
      togetherOffers: game.offers
        .filter((o) => o.offerKind === 'together')
        .map((o) => ({ id: o.id, nameZh: o.nameZh, priceMinor: o.prices[region]?.priceMinor ?? null })),
      completeOffers: game.offers
        .filter((o) => o.offerKind === 'complete')
        .map((o) => ({
          id: o.id,
          nameZh: o.nameZh,
          isEstimated: Boolean(o.prices[region]?.isEstimated),
          priceMinor: o.prices[region]?.priceMinor ?? null,
        })),
    },
    consistencyAlerts,
    nonExhaustiveCount,
    scenarios,
  };
}

function main() {
  const { cacheDir, supplementDir, region } = parseArgs(process.argv.slice(2));
  if (!cacheDir) {
    console.error('Usage: node scripts/audit-cache-100.mjs <cacheDir> [--region=CN|US] [--supplement=<supplementDir>]');
    process.exit(1);
  }
  if (region !== 'CN' && region !== 'US') {
    console.error(`Unsupported region: ${region} (expected CN or US)`);
    process.exit(1);
  }
  let stat;
  try {
    stat = fs.statSync(cacheDir);
  } catch {
    console.error(`Cache directory not found: ${cacheDir}`);
    process.exit(1);
  }
  if (!stat.isDirectory()) {
    console.error(`Path is not a directory: ${cacheDir}`);
    process.exit(1);
  }

  let supplementIndex = null;
  if (supplementDir) {
    let sStat;
    try {
      sStat = fs.statSync(supplementDir);
    } catch {
      console.error(`Supplement directory not found: ${supplementDir}`);
      process.exit(1);
    }
    if (!sStat.isDirectory()) {
      console.error(`Supplement path is not a directory: ${supplementDir}`);
      process.exit(1);
    }
    supplementIndex = loadSupplementDir(supplementDir, region);
  }

  const files = collectJsonFiles(cacheDir);
  const games = [];
  const skippedFiles = [];
  const cacheAppIds = new Set();

  for (const filePath of files) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      skippedFiles.push({ file: path.relative(cacheDir, filePath), reason: `invalid_json: ${err.message}` });
      continue;
    }
    if (!isSnapshotObject(parsed)) {
      skippedFiles.push({ file: path.relative(cacheDir, filePath), reason: 'not_a_game_snapshot' });
      continue;
    }
    if (typeof parsed.region === 'string' && parsed.region.toUpperCase() !== region) {
      skippedFiles.push({
        file: path.relative(cacheDir, filePath),
        reason: `region_mismatch:${parsed.region.toUpperCase()}`,
      });
      continue;
    }
    cacheAppIds.add(parsed.appId);
    games.push(auditGameSnapshot(filePath, cacheDir, parsed, region, supplementIndex));
  }

  const statusCounts = {
    pass_complex_offline: 0,
    pass_single_base_offline: 0,
    estimated_only: 0,
    mixed_timestamp_only: 0,
    insufficient_data: 0,
    fail_consistency: 0,
  };
  const dataTrustCounts = {
    verified: 0,
    complete: 0,
    estimated: 0,
    partial: 0,
  };
  const complexityCounts = {
    multi_edition_or_bundle: 0,
    base_with_dlcs: 0,
    single_base_only: 0,
  };
  const groupings = {
    pass_complex_offline: [],
    pass_single_base_offline: [],
    estimated_only: [],
    mixed_timestamp_only: [],
    insufficient_data: [],
    fail_consistency: [],
    withDeferredDlcs: [],
    withUnpricedImportantDlcs: [],
    withUnpricedBundles: [],
    withEmptyAppsPackages: [],
    withUnverifiedPatches: [],
    withNoPlan: [],
    withNonExhaustive: [],
    withExpiredAtReplay: [],
    withMixedTimestamps: [],
    withTimestampIssues: [],
    withPartialSource: [],
    withUnverifiedDlcOwnership: [],
    withProvenDlcConflicts: [],
    withLegacyMissingDlcOwnershipFields: [],
    withRejectedOwnershipSupplement: [],
    withRejectedSupplement: [],
  };

  let totalScenarios = 0;
  let noPlanScenarios = 0;
  let nonExhaustiveScenarios = 0;
  let consistencyAlertCount = 0;
  const noPlanReasonHistogram = {};

  let totalReused = 0;
  let totalMerged = 0;
  let totalSuppRejectedInGame = 0;
  const combinedRejectedByReason = supplementIndex ? { ...supplementIndex.rejectedByReason } : {};
  let orphanGameCount = 0;

  const rejectedOwnershipSupplementByReason = {};
  let rejectedOwnershipSupplementCount = 0;
  let provenConflictEntCount = 0;
  let legacyMissingFieldDlcCount = 0;

  if (supplementIndex) {
    for (const appId of supplementIndex.byAppId.keys()) {
      if (!cacheAppIds.has(appId)) orphanGameCount++;
    }
  }

  for (const g of games) {
    statusCounts[g.auditStatus] = (statusCounts[g.auditStatus] ?? 0) + 1;
    dataTrustCounts[g.dataTrust] = (dataTrustCounts[g.dataTrust] ?? 0) + 1;
    complexityCounts[g.complexity.complexityTier] = (complexityCounts[g.complexity.complexityTier] ?? 0) + 1;
    if (groupings[g.auditStatus]) groupings[g.auditStatus].push(g.appId);
    if (g.dlcCompleteness.deferredDlcCount > 0) groupings.withDeferredDlcs.push(g.appId);
    if (g.evidenceGaps.unpricedImportantDlcs.length > 0) groupings.withUnpricedImportantDlcs.push(g.appId);
    if (g.evidenceGaps.unpricedBundles.length > 0) groupings.withUnpricedBundles.push(g.appId);
    if (g.evidenceGaps.emptyAppsPackages.length > 0) groupings.withEmptyAppsPackages.push(g.appId);
    if (g.evidenceGaps.unverifiedPatchOffers.length > 0) groupings.withUnverifiedPatches.push(g.appId);
    if (g.nonExhaustiveCount > 0) groupings.withNonExhaustive.push(g.appId);
    if (g.timeWindow.hasExpiredAtReplay) groupings.withExpiredAtReplay.push(g.appId);
    if (g.timeWindow.hasMixedTimestamps) groupings.withMixedTimestamps.push(g.appId);
    if (g.timeWindow.hasTimestampIssue) groupings.withTimestampIssues.push(g.appId);
    if (g.sourceCoverage.isPartialSource) groupings.withPartialSource.push(g.appId);
    if (g.evidenceGaps.hasUnverifiedDlcOwnership) groupings.withUnverifiedDlcOwnership.push(g.appId);
    if (g.evidenceGaps.hasProvenDlcConflict) groupings.withProvenDlcConflicts.push(g.appId);
    if (g.evidenceGaps.legacyMissingOwnershipFieldDlcs.length > 0) {
      groupings.withLegacyMissingDlcOwnershipFields.push(g.appId);
      legacyMissingFieldDlcCount += g.evidenceGaps.legacyMissingOwnershipFieldDlcs.length;
    }
    if (g.evidenceGaps.unverifiedOwnershipSupplementRejects.length > 0) {
      groupings.withRejectedOwnershipSupplement.push(g.appId);
      rejectedOwnershipSupplementCount += g.evidenceGaps.unverifiedOwnershipSupplementRejects.length;
      for (const r of g.evidenceGaps.unverifiedOwnershipSupplementRejects) {
        rejectedOwnershipSupplementByReason[r.reason] = (rejectedOwnershipSupplementByReason[r.reason] ?? 0) + 1;
      }
    }
    provenConflictEntCount += g.evidenceGaps.unverifiedOwnershipDlcs.filter((d) => d.isProvenConflict).length;
    if (g.supplementSummary) {
      totalReused += g.supplementSummary.reusedFromCacheCount;
      totalMerged += g.supplementSummary.mergedFromSupplementCount;
      if (g.supplementSummary.rejectedCount > 0) groupings.withRejectedSupplement.push(g.appId);
      for (const [rk, rv] of Object.entries(g.supplementSummary.rejectedByReason)) {
        combinedRejectedByReason[rk] = (combinedRejectedByReason[rk] ?? 0) + rv;
        totalSuppRejectedInGame += rv;
      }
    }

    let gameHasNoPlan = false;
    consistencyAlertCount += g.consistencyAlerts.length;
    totalScenarios += g.scenarios.length;
    nonExhaustiveScenarios += g.nonExhaustiveCount;
    for (const s of g.scenarios) {
      if (s.primary === null) {
        gameHasNoPlan = true;
        noPlanScenarios++;
        for (const r of s.noPlanReasons) {
          noPlanReasonHistogram[r] = (noPlanReasonHistogram[r] ?? 0) + 1;
        }
      }
    }
    if (gameHasNoPlan) groupings.withNoPlan.push(g.appId);
  }

  const output = {
    schemaVersion: '1.3.1-supplement-audit-v2',
    region,
    cacheDir,
    supplementDir: supplementDir || null,
    generatedAt: new Date().toISOString(),
    totals: {
      gamesAudited: games.length,
      skippedFileCount: skippedFiles.length,
      statusCounts,
      dataTrustCounts,
      complexityCounts,
      gamesWithDeferredDlcs: groupings.withDeferredDlcs.length,
      gamesWithEmptyAppsPackages: groupings.withEmptyAppsPackages.length,
      gamesWithUnpricedBundles: groupings.withUnpricedBundles.length,
      gamesWithIncompleteOffers: games.filter((g) => g.evidenceGaps.incompleteOffers.length > 0).length,
      gamesWithExpiredAtReplay: groupings.withExpiredAtReplay.length,
      gamesWithMixedTimestamps: groupings.withMixedTimestamps.length,
      gamesWithTimestampIssues: groupings.withTimestampIssues.length,
      gamesWithPartialSource: groupings.withPartialSource.length,
      gamesWithUnverifiedDlcOwnership: groupings.withUnverifiedDlcOwnership.length,
      unverifiedOwnershipStats: {
        gamesWithUnverifiedDlcOwnership: groupings.withUnverifiedDlcOwnership.length,
        gamesWithProvenDlcConflicts: groupings.withProvenDlcConflicts.length,
        gamesWithLegacyMissingDlcOwnershipFields: groupings.withLegacyMissingDlcOwnershipFields.length,
        gamesWithRejectedOwnershipSupplement: groupings.withRejectedOwnershipSupplement.length,
        rejectedOwnershipSupplementCount,
        rejectedOwnershipSupplementByReason,
        provenConflictEntCount,
        legacyMissingFieldDlcCount,
      },
      totalScenarios,
      noPlanScenarios,
      nonExhaustiveScenarios,
      noPlanReasonHistogram,
      consistencyAlertCount,
      acceptanceClaim:
        '仅限离线缓存/补充快照的求解器与数据契约核查，不构成商店真实性、人工核验或真实结算正确性终验；单一本体、混合时点、估算价、过期与资料不足项均单独分组，未混入复杂离线完整项。',
    },
    supplementAudit: supplementIndex
      ? {
          enabled: true,
          dir: supplementDir,
          totalFiles: supplementIndex.totalFiles,
          acceptedRawCount: supplementIndex.acceptedRawCount,
          reusedFromCacheCount: totalReused,
          mergedCount: totalMerged,
          orphanGameCount,
          rejectedCount: supplementIndex.rejected.length + totalSuppRejectedInGame,
          rejectedByReason: combinedRejectedByReason,
          globalRejectedSamples: supplementIndex.rejected.slice(0, 50),
        }
      : { enabled: false },
    groupings,
    skippedFiles,
    games,
  };

  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
  if (consistencyAlertCount > 0) {
    process.exit(2);
  }
}

main();
