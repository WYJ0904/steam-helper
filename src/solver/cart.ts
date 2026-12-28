// Pure multi-game shopping list solver (Task 4).
// Merges multiple games into a single exact offer graph to detect cross-game collections,
// prevent duplicate purchases, compare Budget Priority vs Complete Content Priority,
// and separate confirmed prices from checkout-only / estimated prices.
import type {
  CurrencyCode,
  GameRecord,
  ManualQuotesMap,
  Offer,
  PriceSnapshot,
  StoreRegion,
} from '../types/catalog.js';
import { expandGrants, resolveEffectiveOwned } from './ownership.js';
import { buildCompleteQuotes, currentQuote, isSnapshotExpired, REGION_CONFIG } from './recommend.js';
import { solveDetailed } from './solve.js';
import type { SolverOffer } from './types.js';

export type CartMode = 'budget' | 'complete_content';

export interface CartGameRequest {
  game: GameRecord;
  directOwnedIds: string[];
  targetIds: string[];
}

interface CartOfferBucket {
  offer: Offer;
  grants: Set<string>;
  requires: Set<string>;
  sources: { game: GameRecord; offer: Offer }[];
}

// A launcher may sell the exact same DLC for several compatible works.
// Only split a package if every source independently lists that same right
// and all those works. Ordinary cross-game sets keep all prerequisites.
function compatibleEntries(bucket: CartOfferBucket) {
  const {sources, requires, offer} = bucket;
  if (requires.size < 2 || requires.size !== sources.length || offer.offerKind !== 'fixed') return false;
  const launcher = sources[0].game.storeScope?.launcherId;
  const right = offer.grants[0]?.entitlementId;
  if (!launcher || !right) return false;
  return sources.every(({game, offer: row}) => {
    if (game.storeScope?.launcherId !== launcher || row.entityKind !== 'sub' ||
        row.steamId !== offer.steamId || row.contentsIncomplete || row.blockedBy ||
        row.purchaseEligibility === 'unverified' ||
        row.requires.length !== 1 || row.requires[0] !== game.baseEntitlementId ||
        row.grants.length !== 1 || row.grants[0].entitlementId !== right) return false;
    const item = game.entitlements.find(e => e.id === right);
    return item?.appId && right === 'app/' + item.appId && item.category !== 'base' &&
      !item.isCrossGame && !item.isUnlisted &&
      sources.every(s => item.compatibleTitles?.includes(s.game.appId));
  });
}

export interface CartLineItem {
  offerId: string;
  offer: Offer;
  nameZh: string;
  storeUrl: string;
  priceMinor: number;
  currency: CurrencyCode;
  priceCertainty: 'confirmed' | 'checkout_only' | 'manual';
  certaintyReason?: string;
  coveredGameAppIds: number[];
  isCrossGameSaving: boolean;
  isFreeClaim: boolean;
  isIncomplete: boolean;
}

export interface CartSolverReport {
  mode: CartMode;
  region: StoreRegion;
  currency: CurrencyCode;
  gameCount: number;
  targetIds: string[];
  missingIds: string[];
  alreadySatisfied: boolean;
  lines: CartLineItem[];
  confirmedTotalMinor: number;
  checkoutEstimatedMinor: number;
  manualTotalMinor: number;
  /** Total across confirmed + manual + estimated checkout items (explicitly broken down!) */
  combinedTotalMinor: number;
  /** Separate per-game sum (when each game is solved independently) */
  separateTotalMinor: number | null;
  savedByCrossGameMinor: number;
  crossGameOfferIds: string[];
  unpricedTargetIds: string[];
  checkoutOnlyLines: CartLineItem[];
  exhaustive: boolean;
  usedFallbackFromComplete: boolean;
  notes: string[];
}

/**
 * Solves a multi-game shopping list with cross-game bundle deduplication.
 * - `budget`: strictly minimizes total completion cost (confirmed + estimated dynamic bundles).
 * - `complete_content`: prefers confirmed, non-incomplete offers; falls back honestly only for
 *   targets with no confirmed complete coverage.
 */
export function solveShoppingCart(
  entries: CartGameRequest[],
  region: StoreRegion,
  mode: CartMode = 'budget',
  manualQuotes: ManualQuotesMap = {},
  nowMs: number = Date.now(),
): CartSolverReport {
  const regionMeta = REGION_CONFIG[region];
  const currency = regionMeta.currency;
  const notes: string[] = [];

  if (entries.length === 0) {
    return {
      mode,
      region,
      currency,
      gameCount: 0,
      targetIds: [],
      missingIds: [],
      alreadySatisfied: true,
      lines: [],
      confirmedTotalMinor: 0,
      checkoutEstimatedMinor: 0,
      manualTotalMinor: 0,
      combinedTotalMinor: 0,
      separateTotalMinor: 0,
      savedByCrossGameMinor: 0,
      crossGameOfferIds: [],
      unpricedTargetIds: [],
      checkoutOnlyLines: [],
      exhaustive: true,
      usedFallbackFromComplete: false,
      notes,
    };
  }

  // Deduplicate games by appId
  const uniqueEntries = [...new Map(entries.map((e) => [e.game.appId, e])).values()];
  const entToGames = new Map<string, Set<number>>();
  const entIsFree = new Map<string, boolean>();
  const entIncludes = new Map<string, string[]>();
  const ownedSet = new Set<string>();
  const targetSet = new Set<string>();

  for (const { game, directOwnedIds, targetIds } of uniqueEntries) {
    const requested = new Set(targetIds);
    const eff = resolveEffectiveOwned(game, directOwnedIds);
    for (const id of eff.effectiveIds) ownedSet.add(id);
    for (const id of targetIds) targetSet.add(id);
    for (const e of game.entitlements) {
      if (e.isFree) entIsFree.set(e.id, true);
      if (e.includes?.length || !entIncludes.has(e.id)) entIncludes.set(e.id, e.includes ?? []);
      if (!e.isCrossGame && requested.has(e.id)) {
        let gSet = entToGames.get(e.id);
        if (!gSet) {
          gSet = new Set();
          entToGames.set(e.id, gSet);
        }
        gSet.add(game.appId);
      }
    }
  }

  for (const id of expandGrants(ownedSet, entIncludes)) ownedSet.add(id);
  const targetIds = [...targetSet];
  const missingIds = targetIds.filter((id) => !ownedSet.has(id));
  if (missingIds.length === 0) {
    return {
      mode,
      region,
      currency,
      gameCount: uniqueEntries.length,
      targetIds,
      missingIds: [],
      alreadySatisfied: true,
      lines: [],
      confirmedTotalMinor: 0,
      checkoutEstimatedMinor: 0,
      manualTotalMinor: 0,
      combinedTotalMinor: 0,
      separateTotalMinor: 0,
      savedByCrossGameMinor: 0,
      crossGameOfferIds: [],
      unpricedTargetIds: [],
      checkoutOnlyLines: [],
      exhaustive: true,
      usedFallbackFromComplete: false,
      notes: ['所选游戏的目标内容均已拥有，无需再买。'],
    };
  }

  // Merge offers across all games by canonical offer.id (so shared cross-game bundles deduplicate
  // AND a valid price from one game is NEVER overwritten/lost by a missing/null price on another game!)
  function blockedAt(snap: PriceSnapshot | undefined, market: StoreRegion) {
    if (
      !snap ||
      snap.purchasable !== false ||
      snap.region !== market ||
      snap.currency !== REGION_CONFIG[market].currency ||
      isSnapshotExpired(snap, nowMs).expired
    )
      return -Infinity;
    const time = Date.parse(snap.fetchedAt);
    return Number.isFinite(time) && time <= nowMs ? time : -Infinity;
  }
  const conflicts = new Set<string>();
  const mergedOffers = new Map<string, CartOfferBucket>();
  for (const { game } of uniqueEntries) {
    for (const offer of game.offers) {
      let bucket = mergedOffers.get(offer.id);
      if (!bucket) {
        bucket = {
          offer: { ...offer, prices: { ...offer.prices } },
          sources: [],
          grants: new Set(),
          requires: new Set(offer.requires),
        };
        mergedOffers.set(offer.id, bucket);
      } else {
        if (bucket.offer.offerKind !== offer.offerKind) conflicts.add(offer.id);
        // Merge per-region prices: keep valid non-null snapshot if existing is missing or null!
        const nextPrices = { ...bucket.offer.prices };
        for (const [regKey, snap] of Object.entries(offer.prices)) {
          const r = regKey as StoreRegion;
          const prevSnap = nextPrices[r];
          const prevValid = currentQuote(prevSnap, r, nowMs);
          const nextValid = currentQuote(snap, r, nowMs);
          const nextBlock = blockedAt(snap, r);
          const prevBlock = blockedAt(prevSnap, r);
          const newerBlock =
            nextBlock !== -Infinity &&
            nextBlock >= prevBlock &&
            (!prevValid || nextBlock >= Date.parse(prevSnap.fetchedAt));
          const newerPrice =
            nextValid &&
            Date.parse(snap.fetchedAt) > prevBlock &&
            (!prevValid || Date.parse(snap.fetchedAt) > Date.parse(prevSnap.fetchedAt));
          if (!prevSnap || newerPrice || newerBlock) {
            nextPrices[r] = snap;
          }
        }
        const preferredBase = bucket.offer.contentsIncomplete && !offer.contentsIncomplete ? offer : bucket.offer;
        bucket.offer = { ...preferredBase, prices: nextPrices };
      }
      bucket.sources.push({ game, offer });
      for (const grant of expandGrants(
        offer.grants.map((g) => g.entitlementId),
        entIncludes,
      ))
        bucket.grants.add(grant);
      for (const r of offer.requires) bucket.requires.add(r);
    }
  }

  for (const id of conflicts) {
    mergedOffers.delete(id);
    notes.push('同一商品的购买规则有冲突，已排除 ' + id);
  }

  // Variant keys exist only inside this solve. Their grants are identical,
  // so a second route cannot add any rights after the first one is used.
  for (const [id, bucket] of [...mergedOffers]) {
    if (!compatibleEntries(bucket)) continue;
    mergedOffers.delete(id);
    for (const { offer } of bucket.sources) {
      const parent = offer.requires[0];
      mergedOffers.set(id + '@' + parent, {
        ...bucket,
        offer: { ...bucket.offer, requires: [parent] },
        requires: new Set([parent]),
      });
    }
  }

  const buildOfferSetFor = (
    offerBuckets: Map<string, CartOfferBucket>,
    localOwnedSet: Set<string>,
    localEntIsFree: Map<string, boolean>,
    strictConfirmedOnly: boolean,
    localIncludes = entIncludes,
  ): {
    solverOffers: SolverOffer[];
    metaById: Map<string, Omit<CartLineItem, 'coveredGameAppIds' | 'isCrossGameSaving'>>;
  } => {
    const solverOffers: SolverOffer[] = [];
    const metaById = new Map<string, Omit<CartLineItem, 'coveredGameAppIds' | 'isCrossGameSaving'>>();

    for (const [id, bucket] of offerBuckets.entries()) {
      const offer = bucket.offer;
      const grantIds = [...bucket.grants];
      if (grantIds.length === 0) continue;
      if (grantIds.every((gid) => localOwnedSet.has(gid))) continue;

      const snap = offer.prices[region];
      if (snap?.purchasable === false) continue;
      const manual = manualQuotes[region + ':' + offer.id];
      // A personal complete-set quote covers exactly the rights missing
      // when it was recorded. A later checkout step must match too.
      const scoped =
        !!manual &&
        offer.offerKind === 'complete' &&
        (manual?.missingIds !== undefined || bucket.sources.some((s) => s.game.storeScope));
      const missing = scoped ? grantIds.filter((gid) => !localOwnedSet.has(gid)) : [];
      const quoted = manual?.missingIds;
      if (
        manual &&
        (!scoped ||
          (Array.isArray(quoted) &&
            quoted.length === missing.length &&
            missing.every((gid) => quoted.includes(gid)))) &&
        manual.region === region &&
        manual.currency === currency &&
        Number.isSafeInteger(manual.priceMinor) &&
        manual.priceMinor >= 0
      ) {
        if (strictConfirmedOnly && offer.contentsIncomplete) continue;
        solverOffers.push({
          id,
          items: grantIds,
          kind: offer.offerKind === 'complete' && !scoped ? 'fixed' : offer.offerKind,
          price: scoped ? null : manual.priceMinor,
          quotes: scoped ? [{ missing, price: manual.priceMinor }] : undefined,
          requires: [...bucket.requires],
          blockedBy: offer.blockedBy,
          region,
          currency,
          available: true,
          verified: true,
        });
        metaById.set(id, {
          offerId: offer.id,
          offer,
          nameZh: offer.nameZh,
          storeUrl: offer.storeUrl,
          priceMinor: manual.priceMinor,
          currency,
          priceCertainty: 'manual',
          certaintyReason: '用户本机手动报价（结算时请核对）',
          isFreeClaim: false,
          isIncomplete: Boolean(offer.contentsIncomplete),
        });
        continue;
      }

      if (!currentQuote(snap, region, nowMs)) continue;
      if (
        snap.priceMinor === 0 &&
        offer.offerKind !== 'complete' &&
        !grantIds.every((gid) => localEntIsFree.get(gid))
      )
        continue;
      const uncertain = offer.purchaseEligibility === 'unverified' || snap.isEstimated;
      if (strictConfirmedOnly && (offer.contentsIncomplete || offer.offerKind === 'complete' || uncertain)) {
        continue;
      }

      if (offer.offerKind === 'complete') {
        if (offer.contentsIncomplete) continue;
        const { quotes, completeItems, freeItems, exactCurrentPrice } = buildCompleteQuotes(
          offer,
          snap,
          localOwnedSet,
          {
            isEntitlementFree: (gid) => Boolean(localEntIsFree.get(gid)),
            includes: localIncludes,
            groupsOnly: true,
          },
        );
        if (completeItems.length === 0 && quotes.length === 0) continue;
        solverOffers.push({
          id,
          items: grantIds,
          kind: 'complete',
          price: null,
          quotes: quotes.length > 0 ? quotes : undefined,
          completeItems: completeItems.length > 0 ? completeItems : undefined,
          freeItems: freeItems.length > 0 ? freeItems : undefined,
          requires: [...bucket.requires],
          blockedBy: offer.blockedBy,
          region,
          currency,
          available: true,
          verified: true,
        });
        metaById.set(id, {
          offerId: offer.id,
          offer,
          nameZh: offer.nameZh,
          storeUrl: offer.storeUrl,
          priceMinor: exactCurrentPrice ?? snap.priceMinor,
          currency,
          priceCertainty: 'checkout_only',
          certaintyReason: '「集齐一套」动态捆绑包，实际扣减金额需在 Steam 结算页确认',
          isFreeClaim: false,
          isIncomplete: Boolean(offer.contentsIncomplete),
        });
        continue;
      }

      const isFreeClaim = snap.priceMinor === 0 && grantIds.every((gid) => Boolean(localEntIsFree.get(gid)));
      const certainty: CartLineItem['priceCertainty'] =
        uncertain || offer.contentsIncomplete ? 'checkout_only' : 'confirmed';

      solverOffers.push({
        id,
        items: grantIds,
        kind: offer.offerKind,
        price: snap.priceMinor,
        requires: [...bucket.requires],
        blockedBy: offer.blockedBy,
        region,
        currency,
        available: true,
        verified: true,
      });
      metaById.set(id, {
        offerId: offer.id,
        offer,
        nameZh: offer.nameZh,
        storeUrl: offer.storeUrl,
        priceMinor: snap.priceMinor,
        currency,
        priceCertainty: certainty,
        certaintyReason:
          certainty === 'checkout_only'
            ? offer.contentsIncomplete
              ? '部分包含项未完整核实，结算前需确认'
              : '估算价，实际以 Steam 结算页为准'
            : undefined,
        isFreeClaim,
        isIncomplete: Boolean(offer.contentsIncomplete),
      });
    }
    return { solverOffers, metaById };
  };

  let usedFallbackFromComplete = false;
  let chosen = buildOfferSetFor(mergedOffers, ownedSet, entIsFree, mode === 'complete_content');
  let res = solveDetailed({
    catalogBases:uniqueEntries.every(e=>e.game.storeScope)?uniqueEntries.map(e=>e.game.baseEntitlementId):undefined,
    owned: [...ownedSet],
    target: targetIds,
    region,
    currency,
    offers: chosen.solverOffers,
  });

  if (!res && mode === 'complete_content') {
    usedFallbackFromComplete = true;
    notes.push('部分目标仅存在「集齐一套」动态捆绑包或待核实版本，已回退纳入结算时确认项。');
    chosen = buildOfferSetFor(mergedOffers, ownedSet, entIsFree, false);
    res = solveDetailed({
      catalogBases:uniqueEntries.every(e=>e.game.storeScope)?uniqueEntries.map(e=>e.game.baseEntitlementId):undefined,
      owned: [...ownedSet],
      target: targetIds,
      region,
      currency,
      offers: chosen.solverOffers,
    });
  }

  if (!res) {
    return {
      mode,
      region,
      currency,
      gameCount: uniqueEntries.length,
      targetIds,
      missingIds,
      alreadySatisfied: false,
      lines: [],
      confirmedTotalMinor: 0,
      checkoutEstimatedMinor: 0,
      manualTotalMinor: 0,
      combinedTotalMinor: 0,
      separateTotalMinor: null,
      savedByCrossGameMinor: 0,
      crossGameOfferIds: [],
      unpricedTargetIds: missingIds,
      checkoutOnlyLines: [],
      exhaustive: false,
      usedFallbackFromComplete,
      notes: [...notes, '存在缺价或过期商品，无法补齐全部所选目标；未将未知价当作 0 元。'],
    };
  }

  // Compute truly ISOLATED independent per-game baseline sum using each game's OWN owned set & offers (BUG-12 fix)!
  let separateSum = 0;
  let separateAllOk = true;
  for (const { game, directOwnedIds, targetIds: gTargets } of uniqueEntries) {
    const gEff = resolveEffectiveOwned(game, directOwnedIds);
    const gOwnedSet = new Set(gEff.effectiveIds);
    const gEntIsFree = new Map<string, boolean>();
    const gEntIncludes = new Map<string, string[]>();
    for (const e of game.entitlements) {
      if (e.isFree) gEntIsFree.set(e.id, true);
      gEntIncludes.set(e.id, e.includes ?? []);
    }
    const gBuckets = new Map<string, CartOfferBucket>();
    for (const offer of game.offers) {
      const grants = expandGrants(offer.grants.map(g => g.entitlementId), gEntIncludes);
      gBuckets.set(offer.id, { offer, grants, requires: new Set(offer.requires), sources: [{ game, offer }] });
    }
    const gSet = buildOfferSetFor(
      gBuckets,
      gOwnedSet,
      gEntIsFree,
      mode === 'complete_content' && !usedFallbackFromComplete,
      gEntIncludes,
    );
    const gRes = solveDetailed({
      catalogBase:game.storeScope?game.baseEntitlementId:undefined,
      owned: gEff.effectiveIds,
      target: gTargets,
      region,
      currency,
      offers: gSet.solverOffers,
    });
    if (!gRes?.exhaustive) {
      separateAllOk = false;
      break;
    }
    separateSum += gRes.cost;
  }

  const missingSet = new Set(missingIds);
  const simOwned = new Set<string>(ownedSet);
  const lines: CartLineItem[] = [];
  let confirmedTotalMinor = 0;
  let checkoutEstimatedMinor = 0;
  let manualTotalMinor = 0;
  const crossGameOfferIds: string[] = [];

  for (const [index, id] of res.ids.entries()) {
    const meta = chosen.metaById.get(id);
    if (!meta) continue;
    const grants = mergedOffers.get(id)?.grants ?? new Set<string>();
    const touchedGames = new Set<number>();
    // BUG-12 fix: count cross-game coverage STRICTLY on missing requested target entitlements!
    for (const gid of grants) {
      if (!missingSet.has(gid) || simOwned.has(gid)) continue;
      for (const appId of entToGames.get(gid) ?? []) {
        touchedGames.add(appId);
      }
    }
    const coveredGameAppIds = [...touchedGames].sort((a, b) => a - b);
    const isCrossGameSaving = coveredGameAppIds.length >= 2;
    if (isCrossGameSaving) crossGameOfferIds.push(meta.offerId);

    const stepPriceMinor = res.stepPrices[index];
    for (const gid of grants) {
      simOwned.add(gid);
    }

    if (meta.priceCertainty === 'confirmed') confirmedTotalMinor += stepPriceMinor;
    else if (meta.priceCertainty === 'manual') manualTotalMinor += stepPriceMinor;
    else checkoutEstimatedMinor += stepPriceMinor;

    lines.push({ ...meta, priceMinor: stepPriceMinor, coveredGameAppIds, isCrossGameSaving });
  }

  const combinedTotalMinor = confirmedTotalMinor + manualTotalMinor + checkoutEstimatedMinor;
  const separateTotalMinor = res.exhaustive && separateAllOk ? separateSum : null;
  const savedByCrossGameMinor =
    separateTotalMinor !== null && separateTotalMinor > combinedTotalMinor
      ? separateTotalMinor - combinedTotalMinor
      : 0;

  if (crossGameOfferIds.length > 0) {
    notes.push(`识别到 ${crossGameOfferIds.length} 个跨作品合集/捆绑包，已避免重复购买。`);
  }
  const checkoutOnlyLines = lines.filter((l) => l.priceCertainty !== 'confirmed');
  if (checkoutOnlyLines.length > 0) {
    notes.push(`含 ${checkoutOnlyLines.length} 项需在 Steam 结算页确认最终金额的商品，已与确定价格分开列示。`);
  }

  if (!res.exhaustive) {
    notes.push('最优性未经证明（达到计算上限）：当前结果仅为已验证可行方案，请勿视为最终低价保证。');
  }

  return {
    mode,
    region,
    currency,
    gameCount: uniqueEntries.length,
    targetIds,
    missingIds,
    alreadySatisfied: false,
    lines,
    confirmedTotalMinor,
    checkoutEstimatedMinor,
    manualTotalMinor,
    combinedTotalMinor,
    separateTotalMinor,
    savedByCrossGameMinor,
    crossGameOfferIds,
    unpricedTargetIds: [],
    checkoutOnlyLines,
    exhaustive: res.exhaustive,
    usedFallbackFromComplete,
    notes,
  };
}
