// Pure multi-game shopping list solver (Task 4).
// Merges multiple games into a single exact offer graph to detect cross-game collections,
// prevent duplicate purchases, compare Budget Priority vs Complete Content Priority,
// and separate confirmed prices from checkout-only / estimated prices.
import type {
  CurrencyCode,
  GameRecord,
  ManualQuotesMap,
  Offer,
  StoreRegion,
} from '../types/catalog.js';
import { resolveEffectiveOwned } from './ownership.js';
import { buildCompleteQuotes, isSnapshotExpired, REGION_CONFIG, type ExternalOfferFootprint } from './recommend.js';
import { solveDetailed } from './solve.js';
import type { SolverOffer } from './types.js';

export type CartMode = 'budget' | 'complete_content';

export interface CartGameRequest {
  game: GameRecord;
  directOwnedIds: string[];
  targetIds: string[];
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
    const eff = resolveEffectiveOwned(game, directOwnedIds);
    for (const id of eff.effectiveIds) ownedSet.add(id);
    for (const id of targetIds) targetSet.add(id);
    for (const e of game.entitlements) {
      if (e.isFree) entIsFree.set(e.id, true);
      if (e.includes?.length) entIncludes.set(e.id, e.includes);
      if (!e.isCrossGame) {
        let gSet = entToGames.get(e.id);
        if (!gSet) {
          gSet = new Set();
          entToGames.set(e.id, gSet);
        }
        gSet.add(game.appId);
      }
    }
  }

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
  const mergedOffers = new Map<string, { offer: Offer; grants: Set<string>; requires: Set<string> }>();
  for (const { game } of uniqueEntries) {
    for (const offer of game.offers) {
      let bucket = mergedOffers.get(offer.id);
      if (!bucket) {
        bucket = {
          offer: { ...offer, prices: { ...offer.prices } },
          grants: new Set(),
          requires: new Set(offer.requires),
        };
        mergedOffers.set(offer.id, bucket);
      } else {
        // Merge per-region prices: keep valid non-null snapshot if existing is missing or null!
        const nextPrices = { ...bucket.offer.prices };
        for (const [regKey, snap] of Object.entries(offer.prices)) {
          const r = regKey as StoreRegion;
          const prevSnap = nextPrices[r];
          const prevValid = prevSnap && prevSnap.priceMinor !== null && prevSnap.purchasable;
          const nextValid = snap && snap.priceMinor !== null && snap.purchasable;
          if (!prevSnap || (!prevValid && nextValid)) {
            nextPrices[r] = snap;
          }
        }
        const preferredBase = bucket.offer.contentsIncomplete && !offer.contentsIncomplete ? offer : bucket.offer;
        bucket.offer = { ...preferredBase, prices: nextPrices };
      }
      for (const g of offer.grants) {
        bucket.grants.add(g.entitlementId);
        for (const childId of entIncludes.get(g.entitlementId) ?? []) {
          bucket.grants.add(childId);
        }
      }
      for (const r of offer.requires) bucket.requires.add(r);
    }
  }

  const buildOfferSetFor = (
    offerBuckets: Map<string, { offer: Offer; grants: Set<string>; requires: Set<string> }>,
    localOwnedSet: Set<string>,
    localEntIsFree: Map<string, boolean>,
    strictConfirmedOnly: boolean,
  ): {
    solverOffers: SolverOffer[];
    metaById: Map<string, Omit<CartLineItem, 'coveredGameAppIds' | 'isCrossGameSaving'>>;
  } => {
    const solverOffers: SolverOffer[] = [];
    const metaById = new Map<string, Omit<CartLineItem, 'coveredGameAppIds' | 'isCrossGameSaving'>>();

    const externalFootprints: ExternalOfferFootprint[] = [...offerBuckets.entries()].map(
      ([oid, b]) => ({ id: oid, grantIds: b.grants }),
    );

    for (const [id, bucket] of offerBuckets.entries()) {
      const offer = bucket.offer;
      const grantIds = [...bucket.grants];
      if (grantIds.length === 0) continue;
      if (grantIds.every((gid) => localOwnedSet.has(gid))) continue;

      const manual = manualQuotes[`${region}:${id}`];
      if (
        manual &&
        manual.region === region &&
        manual.currency === currency &&
        Number.isSafeInteger(manual.priceMinor) &&
        manual.priceMinor >= 0
      ) {
        if (strictConfirmedOnly && offer.contentsIncomplete) continue;
        solverOffers.push({
          id,
          items: grantIds,
          kind: offer.offerKind === 'complete' ? 'fixed' : offer.offerKind,
          price: manual.priceMinor,
          requires: [...bucket.requires],
          region,
          currency,
          available: true,
          verified: true,
        });
        metaById.set(id, {
          offerId: id,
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

      const snap = offer.prices[region];
      if (!snap || !snap.purchasable) continue;
      const { expired, promoEnded } = isSnapshotExpired(snap, nowMs);
      if (expired || promoEnded) continue;
      if (snap.priceMinor === null || !Number.isSafeInteger(snap.priceMinor) || snap.priceMinor < 0) continue;

      if (strictConfirmedOnly && (offer.contentsIncomplete || offer.offerKind === 'complete' || snap.isEstimated)) {
        continue;
      }

      if (offer.offerKind === 'complete') {
        const { quotes, completeItems, freeItems, exactCurrentPrice } = buildCompleteQuotes(offer, snap, localOwnedSet, {
          isEntitlementFree: (gid) => Boolean(localEntIsFree.get(gid)),
          externalOffers: externalFootprints,
        });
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
          region,
          currency,
          available: true,
          verified: true,
        });
        metaById.set(id, {
          offerId: id,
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
        snap.isEstimated || offer.contentsIncomplete ? 'checkout_only' : 'confirmed';

      solverOffers.push({
        id,
        items: grantIds,
        kind: offer.offerKind,
        price: snap.priceMinor,
        requires: [...bucket.requires],
        region,
        currency,
        available: true,
        verified: true,
      });
      metaById.set(id, {
        offerId: id,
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
      if (e.includes?.length) gEntIncludes.set(e.id, e.includes);
    }
    const gBuckets = new Map<string, { offer: Offer; grants: Set<string>; requires: Set<string> }>();
    for (const offer of game.offers) {
      const grants = new Set<string>();
      for (const g of offer.grants) {
        grants.add(g.entitlementId);
        for (const childId of gEntIncludes.get(g.entitlementId) ?? []) grants.add(childId);
      }
      gBuckets.set(offer.id, { offer, grants, requires: new Set(offer.requires) });
    }
    const gSet = buildOfferSetFor(
      gBuckets,
      gOwnedSet,
      gEntIsFree,
      mode === 'complete_content' && !usedFallbackFromComplete,
    );
    const gRes = solveDetailed({
      owned: gEff.effectiveIds,
      target: gTargets,
      region,
      currency,
      offers: gSet.solverOffers,
    });
    if (!gRes) {
      separateAllOk = false;
      break;
    }
    separateSum += gRes.cost;
  }

  const missingSet = new Set(missingIds);
  const solverOfferById = new Map(chosen.solverOffers.map((so) => [so.id, so]));
  const simOwned = new Set<string>(ownedSet);
  const lines: CartLineItem[] = [];
  let confirmedTotalMinor = 0;
  let checkoutEstimatedMinor = 0;
  let manualTotalMinor = 0;
  const crossGameOfferIds: string[] = [];

  for (const id of res.ids) {
    const meta = chosen.metaById.get(id);
    if (!meta) continue;
    const solverOffer = solverOfferById.get(id);
    const grants = mergedOffers.get(id)?.grants ?? new Set<string>();
    const touchedGames = new Set<number>();
    // BUG-12 fix: count cross-game coverage STRICTLY on missing requested target entitlements!
    for (const gid of grants) {
      if (!missingSet.has(gid)) continue;
      for (const appId of entToGames.get(gid) ?? []) {
        touchedGames.add(appId);
      }
    }
    const coveredGameAppIds = [...touchedGames].sort((a, b) => a - b);
    const isCrossGameSaving = coveredGameAppIds.length >= 2;
    if (isCrossGameSaving) crossGameOfferIds.push(id);

    // Recompute dynamic CTS price sequentially against the real remaining unowned items
    // at THIS purchase step so earlier offers in res.ids properly reduce the bundle estimate.
    let stepPriceMinor = meta.priceMinor;
    if (solverOffer?.kind === 'complete') {
      const addedItems = solverOffer.items.filter((gid) => !simOwned.has(gid));
      if (Array.isArray(solverOffer.completeItems) && solverOffer.completeItems.length > 0) {
        let sum = 0;
        for (const g of solverOffer.completeItems) {
          if (g.items.some((gid) => !simOwned.has(gid))) {
            sum += g.price;
          }
        }
        const freeSet = new Set(solverOffer.freeItems ?? []);
        if (
          Number.isSafeInteger(sum) &&
          sum >= 0 &&
          (sum > 0 || addedItems.every((gid) => freeSet.has(gid)))
        ) {
          stepPriceMinor = sum;
        }
      } else if (Array.isArray(solverOffer.quotes) && solverOffer.quotes.length > 0) {
        const missingKey = [...new Set(addedItems)].sort().join('\u0000');
        const matchedQuote = solverOffer.quotes.find(
          (q) => [...new Set(q.missing)].sort().join('\u0000') === missingKey,
        );
        if (matchedQuote && Number.isSafeInteger(matchedQuote.price) && matchedQuote.price >= 0) {
          stepPriceMinor = matchedQuote.price;
        }
      }
    }

    for (const gid of solverOffer?.items ?? grants) {
      simOwned.add(gid);
    }

    if (meta.priceCertainty === 'confirmed') confirmedTotalMinor += stepPriceMinor;
    else if (meta.priceCertainty === 'manual') manualTotalMinor += stepPriceMinor;
    else checkoutEstimatedMinor += stepPriceMinor;

    lines.push({ ...meta, priceMinor: stepPriceMinor, coveredGameAppIds, isCrossGameSaving });
  }

  const combinedTotalMinor = confirmedTotalMinor + manualTotalMinor + checkoutEstimatedMinor;
  const separateTotalMinor = separateAllOk ? separateSum : null;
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
