import type {
  CurrencyCode,
  Entitlement,
  GameRecord,
  GoalId,
  ManualQuotesMap,
  Offer,
  PriceSnapshot,
  StoreRegion,
} from '../types/catalog.js';
import { solveDetailed } from './solve.js';
import { expandGrants, resolveEffectiveOwned } from './ownership.js';
import type { CompleteQuote, DynamicCompleteGroup, SolverOffer } from './types.js';

export interface PricedOfferInfo {
  offer: Offer;
  priceMinor: number;
  initialPriceMinor?: number | null;
  discountPercent?: number;
  currency: CurrencyCode;
  isManual: boolean;
  isFreeClaim: boolean;
  fetchedAt?: string;
  validUntil?: string;
  promoEndsAt?: string;
  promoLabel?: string;
  sourceLabel: string;
  sourceUrl: string;
  note?: string;
  isCompleteQuote?: boolean;
  isEstimated?: boolean;
}

export interface ExcludedOfferWarning {
  offerId: string;
  nameZh: string;
  reason: 'expired' | 'promo_ended' | 'unpriced' | 'unpurchasable' | 'wrong_region' | 'missing_complete_quote' | 'blocked_together';
  reasonText: string;
  storeUrl: string;
}

export interface ComputedPlan {
  id: string;
  label: string;
  summary: string;
  offerIds: string[];
  offers: PricedOfferInfo[];
  paidOffers: PricedOfferInfo[];
  freeOffers: PricedOfferInfo[];
  totalMinor: number;
  currency: CurrencyCode;
  coversTargetIds: string[];
  extraIds: string[];
  duplicateIds: string[];
  diffFromPrimaryMinor: number;
  usesManualQuote: boolean;
  usesEstimatedPrice: boolean;
  exhaustive: boolean;
  isOptimalLabel: string;
  dataTimestamp?: string;
}

export interface RecommendationReport {
  region: StoreRegion;
  currency: CurrencyCode;
  /** User's direct selections */
  directOwnedIds: string[];
  /** Expanded owned IDs including verified pass/wrapper contents */
  ownedIds: string[];
  /** Child entitlement ID -> parent ID(s) in directOwnedIds that cover it */
  derivedBy: Record<string, string[]>;
  targetIds: string[];
  missingIds: string[];
  alreadySatisfied: boolean;
  onlyFreeMissing: boolean;
  primary: ComputedPlan | null;
  alternatives: ComputedPlan[];
  warnings: ExcludedOfferWarning[];
  hasIncompleteCoverage: boolean;
  usesAnyManualQuote: boolean;
  unpricedTargetIds: string[];
  /** Target entitlements imported as 'unknown' (not yet confirmed owned/unowned by user) */
  unconfirmedTargetIds: string[];
}

export const REGION_CONFIG: Record<StoreRegion, { code: StoreRegion; label: string; shortLabel: string; currency: CurrencyCode; symbol: string }> = {
  CN: { code: 'CN', label: '中国区 (CNY)', shortLabel: 'CNY', currency: 'CNY', symbol: '¥' },
  US: { code: 'US', label: '美国区 (USD)', shortLabel: 'USD', currency: 'USD', symbol: '$' },
  JP: { code: 'JP', label: '日本区 (JPY)', shortLabel: 'JPY', currency: 'JPY', symbol: '¥' },
  HK: { code: 'HK', label: '香港区 (HKD)', shortLabel: 'HKD', currency: 'HKD', symbol: 'HK$' },
  TW: { code: 'TW', label: '台湾区 (TWD)', shortLabel: 'TWD', currency: 'TWD', symbol: 'NT$' },
  GB: { code: 'GB', label: '英国区 (GBP)', shortLabel: 'GBP', currency: 'GBP', symbol: '£' },
  EU: { code: 'EU', label: '欧元区 (EUR · 德国区参考)', shortLabel: 'EUR (de)', currency: 'EUR', symbol: '€' },
};

/**
 * Expands any pure wrapper entitlement (e.g., Season Pass with verified `includes`)
 * into its underlying content entitlements so owning both individual DLCs satisfies
 * story/playable/all_dlc without redundantly demanding the Season Pass itself.
 */
export function getGoalTargetIds(
  game: GameRecord,
  goal: GoalId,
  customTargetIds: string[],
): string[] {
  const entById = new Map(game.entitlements.map((e) => [e.id, e]));
  const baseId = game.baseEntitlementId;
  if (game.storeScope?.titles) return [];
  const nonCross = game.entitlements.filter(
    (e) =>
      !e.isCrossGame &&
      (!game.storeScope || e.playability !== 'unverified' || goal === 'all_dlc') &&
      !e.isUnlisted &&
      !e.isPlayableComponent &&
      !e.isBundleBonus &&
      (!e.isPreorder || goal === 'all_dlc') &&
      !['unavailable', 'upcoming', 'timed'].includes(e.availability ?? ''),
  );

  const expandTargets = (rawIds: string[], goalFilter?: GoalId): string[] => {
    const out = new Set<string>();
    const allowCategory = (cat: Entitlement['category']): boolean => {
      if (!goalFilter || goalFilter === 'custom') return true;
      if (goalFilter === 'story') return cat === 'base' || cat === 'story' || cat === 'season_pass';
      if (goalFilter === 'playable') {
        return cat === 'base' || cat === 'story' || cat === 'gameplay' || cat === 'season_pass';
      }
      return cat !== 'unknown';
    };
    const visit = (id: string, seen: Set<string>, fromWrapper: boolean) => {
      if (seen.has(id)) return;
      seen.add(id);
      const ent = entById.get(id);
      if (!ent) {
        out.add(id);
        return;
      }
      // When expanding a wrapper (like a Season Pass or Expansion Pack) for a narrower goal,
      // skip pure cosmetic/audio/consumable bonus items so 'story' never demands skins or soundtracks!
      if (fromWrapper && (ent.isCrossGame || ent.isPreorder&&goalFilter!=='all_dlc'&&goalFilter!=='custom'|| !allowCategory(ent.category))) return;
      // Base game entitlement is a real atomic target (NOT a pure wrapper), even when it also
      // expands sub-components in ownership.ts!
      if ((ent.hasDistinctLicense && goalFilter!=='playable') || ent.category === 'base' || ent.category === 'audio_art' || !ent.includes || ent.includes.length === 0) {
        out.add(id);
      } else {
        // The official pass description may confirm story content without
        // classifying each chapter. Keep playable members in that narrow case.
        const mixedStory =
          goalFilter === 'story' &&
          ent.containsStory &&
          !ent.includes.some((id) => entById.get(id)?.category === 'story');
        for (const childId of ent.includes) {
          const child = entById.get(childId);
          if (mixedStory && child?.category === 'gameplay' && !child.isCrossGame) out.add(childId);
          else visit(childId, seen, true);
        }
      }
    };
    for (const id of rawIds) visit(id, new Set(), false);
    return [...out];
  };

  if (goal === 'story') {
    const ids = nonCross
      .filter(
        (e) =>
          !e.includedInBase &&
          (e.category === 'base' ||
            e.category === 'story' ||
            (e.category === 'season_pass' && e.containsStory === true)),
      )
      .map((e) => e.id);
    return expandTargets([baseId, ...ids], 'story');
  }
  if (goal === 'playable') {
    const ids = nonCross
      .filter(
        (e) =>
          !e.includedInBase &&
          (e.category === 'base' ||
            e.category === 'story' ||
            e.category === 'gameplay' ||
            e.category === 'season_pass'),
      )
      .map((e) => e.id);
    return expandTargets([baseId, ...ids], 'playable');
  }
  if (goal === 'all_dlc') {
    const ids = nonCross
      .filter((e) => !e.includedInBase && e.category !== 'unknown')
      .map((e) => e.id);
    return expandTargets([baseId, ...ids], 'all_dlc');
  }
  return expandTargets(customTargetIds, 'custom');
}

export function isSnapshotExpired(snapshot: PriceSnapshot, nowMs: number): { expired: boolean; promoEnded: boolean } {
  const validMs = Date.parse(snapshot.validUntil);
  if (!Number.isFinite(validMs) || nowMs >= validMs) {
    return { expired: true, promoEnded: false };
  }
  if (snapshot.promoEndsAt) {
    const promoMs = Date.parse(snapshot.promoEndsAt);
    if (!Number.isFinite(promoMs) || nowMs >= promoMs) {
      return { expired: false, promoEnded: true };
    }
  }
  return { expired: false, promoEnded: false };
}

export function currentQuote(snap: PriceSnapshot | undefined, region: StoreRegion, now: number): snap is PriceSnapshot & { priceMinor: number } {
  if (!snap?.purchasable || snap.region !== region || snap.currency !== REGION_CONFIG[region].currency ||
      !Number.isSafeInteger(snap.priceMinor) || snap.priceMinor === null || snap.priceMinor < 0) return false;
  const {expired, promoEnded} = isSnapshotExpired(snap, now);
  return !expired && !promoEnded;
}

export interface ExternalOfferFootprint {
  id: string;
  grantIds: Set<string>;
}

/**
 * Shared Complete-The-Set (CTS) quote generator used by both single-game (`recommend.ts`)
 * and multi-game (`cart.ts`) solvers:
 * - Eliminates the >10 item cliff via exact equivalence-class compression over competing external offers
 *   (plus direct competing-offer footprints when >12 independent variable classes exist).
 * - NEVER emits a ¥0.00 quote unless every remaining unowned item is verified free (`isFree === true`),
 *   preventing false ¥0.00 plans when only 0/0/0 bundle-included items remain unowned.
 */
export function buildCompleteQuotes(
  offer: Offer,
  snapshot: PriceSnapshot,
  ownedSet: Set<string>,
  options: {
    isEntitlementFree?: (id: string) => boolean;
    externalOffers?: ExternalOfferFootprint[];
    includes?: ReadonlyMap<string, string[]>;
    groupsOnly?: boolean;
  } = {},
): {
  quotes: CompleteQuote[];
  completeItems: DynamicCompleteGroup[];
  freeItems: string[];
  exactCurrentPrice: number | null;
} {
  const isFree = options.isEntitlementFree ?? (() => false);
  const items = snapshot.completeItems;
  if (!items || items.length === 0) {
    return { quotes: [], completeItems: [], freeItems: [], exactCurrentPrice: null };
  }
  const allOfferIds = [...new Set(offer.grants.map((g) => g.entitlementId))];
  if (allOfferIds.length === 0) {
    return { quotes: [], completeItems: [], freeItems: [], exactCurrentPrice: null };
  }
  for (const it of items) {
    if (
      !it ||
      !Array.isArray(it.entitlementIds) ||
      it.entitlementIds.length === 0 ||
      it.entitlementIds.some((id) => typeof id !== 'string' || !id) ||
      !Number.isSafeInteger(it.priceMinor) ||
      it.priceMinor < 0
    ) {
      return { quotes: [], completeItems: [], freeItems: [], exactCurrentPrice: null };
    }
  }
  if (new Set(items.map(it=>it.packageId)).size!==items.length ||
      items.reduce((sum,it)=>sum+it.priceMinor,0)!==snapshot.priceMinor) {
    return {quotes:[],completeItems:[],freeItems:[],exactCurrentPrice:null};
  }
  const itemGroups = items.map((it) => ({
    priceMinor: it.priceMinor,
    ids: [...new Set(it.entitlementIds)],
    isBundleIncludedZero:
      Boolean(it.isBundleIncludedZero) ||
      (it.priceMinor === 0 && it.basePriceMinor === 0 && it.finalPriceMinor === 0 && !it.entitlementIds.every(isFree)),
  }));
  const coveredByItems = new Set<string>();
  for (const g of itemGroups) {
    for (const id of g.ids) coveredByItems.add(id);
  }
  // Never treat a partial completeItems list as a full bundle quote
  if (coveredByItems.size !== allOfferIds.length || allOfferIds.some((id) => !coveredByItems.has(id))) {
    return { quotes: [], completeItems: [], freeItems: [], exactCurrentPrice: null };
  }

  const freeItems = allOfferIds.filter((id) => isFree(id));
  const dynamicGroups: DynamicCompleteGroup[] = itemGroups.map((g) => ({
    items: options.includes ? [...expandGrants(g.ids, options.includes)] : g.ids,
    price: g.priceMinor,
  }));

  const currentMissing = allOfferIds.filter((id) => !ownedSet.has(id));
  const currentUnownedGroups = itemGroups.filter((g) => g.ids.some((id) => !ownedSet.has(id)));
  const currentPrice = currentUnownedGroups.reduce((acc, g) => acc + g.priceMinor, 0);
  if (!Number.isSafeInteger(currentPrice) || currentPrice < 0) {
    return { quotes: [], completeItems: [], freeItems: [], exactCurrentPrice: null };
  }

  const quoteMap = new Map<string, CompleteQuote>();
  const addQuote = (missing: string[], price: number) => {
    const sorted = [...new Set(missing)].sort();
    if (sorted.length === 0 || !Number.isSafeInteger(price) || price < 0) return;
    // IRONCLAD BUG-07 GUARD: Never emit a ¥0.00 CTS quote unless EVERY remaining unowned item is verified free!
    if (price === 0 && !sorted.every(isFree)) return;
    quoteMap.set(sorted.join('\u0000'), { missing: sorted, price });
  };

  const currentPriceValid =
    currentMissing.length > 0 &&
    Number.isSafeInteger(currentPrice) &&
    (currentPrice > 0 || currentMissing.every(isFree));

  if (currentPriceValid) {
    addQuote(currentMissing, currentPrice);
  }

  if (!options.groupsOnly && currentUnownedGroups.length > 0) {
    const externalOffers = (options.externalOffers ?? []).filter((eo) => eo.id !== offer.id);
    if (externalOffers.length === 0 && currentUnownedGroups.length <= 10) {
      // Legacy standalone call with no external offer context: exact full enumeration up to 10 groups
      const totalSubsets = 1 << currentUnownedGroups.length;
      for (let mask = 1; mask < totalSubsets; mask++) {
        let price = 0;
        const missing: string[] = [];
        for (let i = 0; i < currentUnownedGroups.length; i++) {
          if ((mask & (1 << i)) !== 0) {
            price += currentUnownedGroups[i].priceMinor;
            for (const id of currentUnownedGroups[i].ids) {
              if (!ownedSet.has(id)) missing.push(id);
            }
          }
        }
        addQuote(missing, price);
      }
    } else if (externalOffers.length > 0) {
      // BUG-06 exact equivalence-class compression:
      // Items untouched by any other offer form an indivisible `fixedBlock`; items touched by the exact
      // same set of external offers collapse into a single variable super-group!
      const fixedMissing: string[] = [];
      let fixedPrice = 0;
      const classMap = new Map<string, { priceMinor: number; missing: string[]; externalIdx: number[] }>();

      for (const g of currentUnownedGroups) {
        const unownedIds = g.ids.filter((id) => !ownedSet.has(id));
        const coveringExt: number[] = [];
        for (let ei = 0; ei < externalOffers.length; ei++) {
          if (unownedIds.some((id) => externalOffers[ei].grantIds.has(id))) {
            coveringExt.push(ei);
          }
        }
        if (coveringExt.length === 0) {
          fixedPrice += g.priceMinor;
          fixedMissing.push(...unownedIds);
        } else {
          const sig = coveringExt.join(',');
          const existing = classMap.get(sig);
          if (existing) {
            existing.priceMinor += g.priceMinor;
            existing.missing.push(...unownedIds);
          } else {
            classMap.set(sig, {
              priceMinor: g.priceMinor,
              missing: [...unownedIds],
              externalIdx: coveringExt,
            });
          }
        }
      }

      const varGroups = [...classMap.values()];
      if (varGroups.length <= 12) {
        const total = 1 << varGroups.length;
        for (let mask = 0; mask < total; mask++) {
          let price = fixedPrice;
          const missing = [...fixedMissing];
          for (let i = 0; i < varGroups.length; i++) {
            if ((mask & (1 << i)) !== 0) {
              price += varGroups[i].priceMinor;
              missing.push(...varGroups[i].missing);
            }
          }
          addQuote(missing, price);
        }
      } else {
        // Giant 75-item bundle with >12 independent standalone offers:
        // Emit exact quotes after removing each single competing offer and every pair of competing offers!
        const touchingExt = externalOffers.filter((eo) =>
          currentUnownedGroups.some((g) => g.ids.some((id) => !ownedSet.has(id) && eo.grantIds.has(id))),
        );
        const emitAfterAcquiring = (acquired: Set<string>) => {
          let price = 0;
          const missing: string[] = [];
          for (const g of currentUnownedGroups) {
            const rem = g.ids.filter((id) => !ownedSet.has(id) && !acquired.has(id));
            if (rem.length > 0) {
              price += g.priceMinor;
              missing.push(...rem);
            }
          }
          addQuote(missing, price);
        };
        for (let i = 0; i < touchingExt.length; i++) {
          emitAfterAcquiring(touchingExt[i].grantIds);
          for (let j = i + 1; j < touchingExt.length && j < i + 25; j++) {
            const combined = new Set<string>([...touchingExt[i].grantIds, ...touchingExt[j].grantIds]);
            emitAfterAcquiring(combined);
          }
        }
      }
    }
  }

  return {
    quotes: [...quoteMap.values()],
    completeItems: dynamicGroups,
    freeItems,
    exactCurrentPrice: currentPriceValid ? currentPrice : null,
  };
}

function getEffectiveSolverOffers(
  game: GameRecord,
  region: StoreRegion,
  effectiveOwnedSet: Set<string>,
  missingTargetSet: Set<string>,
  manualQuotes: ManualQuotesMap,
  nowMs: number,
  excludedIds: Set<string> = new Set(),
): {
  solverOffers: SolverOffer[];
  infoById: Map<string, PricedOfferInfo>;
  warnings: ExcludedOfferWarning[];
  hasIncompleteCoverage: boolean;
  usesManual: boolean;
} {
  const regionMeta = REGION_CONFIG[region];
  const entById = new Map(game.entitlements.map((e) => [e.id, e]));
  const solverOffers: SolverOffer[] = [];
  const infoById = new Map<string, PricedOfferInfo>();
  const warnings: ExcludedOfferWarning[] = [];
  let hasIncompleteCoverage = false;
  let usesManual = false;

  const includes = new Map(game.entitlements.map(e => [e.id, e.includes ?? []]));

  for (const offer of game.offers) {
    if (excludedIds.has(offer.id)||offer.blockedBy&&effectiveOwnedSet.has(offer.blockedBy)) continue;

    // Expand grants through verified entitlement includes as well
    const rawGrantIds = offer.grants.map((g) => g.entitlementId);
    const grantIds = [...expandGrants(rawGrantIds, includes)];

    // Never treat an empty-grant offer as "already owned" or purchasable; flag coverage incomplete when unverified.
    if (grantIds.length === 0) {
      if (offer.contentsIncomplete) {
        hasIncompleteCoverage = true;
      }
      continue;
    }

    if (offer.contentsIncomplete) {
      hasIncompleteCoverage = true;
    }

    // If every granted entitlement is already effectively owned, skip silently
    if (grantIds.every((id) => effectiveOwnedSet.has(id))) continue;

    const touchesMissing = grantIds.some((id) => missingTargetSet.has(id));
    const manualKey = `${region}:${offer.id}`;
    const manualEntry = manualQuotes[manualKey];
    const missing = grantIds.filter((k) => !effectiveOwnedSet.has(k)).sort();
    const bound = manualEntry?.missingIds;
    const matches =
      offer.offerKind !== 'complete' ||
      (Array.isArray(bound)
        ? bound.length === missing.length && [...bound].sort().every((k, i) => k === missing[i])
        : !game.storeScope);

    if (offer.offerKind === 'together' && touchesMissing && grantIds.some((id) => effectiveOwnedSet.has(id))) {
      warnings.push({
        offerId: offer.id,
        nameZh: offer.nameZh,
        reason: 'blocked_together',
        reasonText: '该商品为「必须一并购买」捆绑包，你已拥有其中部分内容，Steam 不允许再次购买。',
        storeUrl: offer.storeUrl,
      });
    }

    const snap = offer.prices[region];
    if (offer.purchaseEligibility === 'unverified' && touchesMissing) hasIncompleteCoverage = true;
    if (
      snap?.purchasable !== false &&
      manualEntry &&
      matches &&
      manualEntry.region === region &&
      manualEntry.currency === regionMeta.currency &&
      Number.isSafeInteger(manualEntry.priceMinor) &&
      manualEntry.priceMinor >= 0
    ) {
      usesManual = true;
      solverOffers.push({
        id: offer.id,
        items: grantIds,
        kind: offer.offerKind === 'complete' && !bound ? 'fixed' : offer.offerKind,
        price: offer.offerKind === 'complete' && bound ? null : manualEntry.priceMinor,
        quotes: offer.offerKind === 'complete' && bound ? [{ missing, price: manualEntry.priceMinor }] : undefined,
        requires: offer.requires,
        blockedBy: offer.blockedBy,
        region,
        currency: regionMeta.currency,
        available: true,
        verified: true,
      });
      infoById.set(offer.id, {
        offer,
        priceMinor: manualEntry.priceMinor,
        currency: regionMeta.currency,
        isManual: true,
        isFreeClaim: false,
        fetchedAt: manualEntry.updatedAt,
        sourceLabel: '手动报价（仅本机）',
        sourceUrl: offer.storeUrl,
        note: '你手动填写的结算报价，未混入公共价格库。',
      });
      continue;
    }

    if (!snap || snap.region !== region || snap.currency !== regionMeta.currency) {
      if (touchesMissing) {
        hasIncompleteCoverage = true;
        warnings.push({
          offerId: offer.id,
          nameZh: offer.nameZh,
          reason: 'wrong_region',
          reasonText: `暂无 ${regionMeta.label} 报价，已从当前比价中排除。`,
          storeUrl: offer.storeUrl,
        });
      }
      continue;
    }

    if (!snap.purchasable) {
      if (touchesMissing) {
        warnings.push({
          offerId: offer.id,
          nameZh: offer.nameZh,
          reason: 'unpurchasable',
          reasonText: snap.conditionNote || '当前不可单独购买，已排除。',
          storeUrl: offer.storeUrl,
        });
      }
      continue;
    }

    const { expired, promoEnded } = isSnapshotExpired(snap, nowMs);
    if (expired || promoEnded) {
      if (touchesMissing) {
        hasIncompleteCoverage = true;
        warnings.push({
          offerId: offer.id,
          nameZh: offer.nameZh,
          reason: promoEnded ? 'promo_ended' : 'expired',
          reasonText: promoEnded
            ? '促销时间已结束，旧促销价已退出比价，请到 Steam 确认当前价格或手填。'
            : '价格快照已超过有效期，已退出当前比价，请到 Steam 核对最新价格。',
          storeUrl: offer.storeUrl,
        });
      }
      continue;
    }

    if (offer.offerKind === 'complete') {
      if (offer.contentsIncomplete || snap.priceMinor === null || !Number.isSafeInteger(snap.priceMinor) || snap.priceMinor < 0) {
        if (touchesMissing) {
          hasIncompleteCoverage = true;
          warnings.push({
            offerId: offer.id,
            nameZh: offer.nameZh,
            reason: snap.priceMinor === null ? 'unpriced' : 'missing_complete_quote',
            reasonText: snap.conditionNote || '「集齐一套」捆绑包缺少完整内容或有效报价，已退出确定比价。',
            storeUrl: offer.storeUrl,
          });
        }
        continue;
      }
      const { quotes, completeItems, freeItems, exactCurrentPrice } = buildCompleteQuotes(offer, snap, effectiveOwnedSet, {
        isEntitlementFree: (id) => Boolean(entById.get(id)?.isFree),
        includes, groupsOnly: true,
      });
      if (exactCurrentPrice === null || (completeItems.length === 0 && quotes.length === 0)) {
        if (touchesMissing) {
          hasIncompleteCoverage = true;
          warnings.push({
            offerId: offer.id,
            nameZh: offer.nameZh,
            reason: 'missing_complete_quote',
            reasonText: '「集齐一套」捆绑包缺少与你当前拥有状态匹配的精确报价，已退出确定比价。',
            storeUrl: offer.storeUrl,
          });
        }
        continue;
      }
      solverOffers.push({
        id: offer.id,
        items: grantIds,
        kind: 'complete',
        price: null,
        quotes: quotes.length > 0 ? quotes : undefined,
        completeItems: completeItems.length > 0 ? completeItems : undefined,
        freeItems: freeItems.length > 0 ? freeItems : undefined,
        requires: offer.requires, blockedBy:offer.blockedBy,
        region,
        currency: regionMeta.currency,
        available: true,
        verified: true,
      });
      infoById.set(offer.id, {
        offer,
        priceMinor: exactCurrentPrice ?? snap.priceMinor ?? 0,
        initialPriceMinor: snap.initialPriceMinor,
        discountPercent: snap.bundleDiscountPct ?? snap.discountPercent,
        currency: regionMeta.currency,
        isManual: false,
        isFreeClaim: false,
        fetchedAt: snap.fetchedAt,
        validUntil: snap.validUntil,
        promoEndsAt: snap.promoEndsAt,
        promoLabel: snap.promoLabel,
        sourceLabel: snap.sourceLabel,
        sourceUrl: snap.sourceUrl,
        note: snap.conditionNote,
        isCompleteQuote: true,
        // BUG-08: ALL Complete-The-Set bundles are personalized estimates, NEVER verified fixed lowest!
        isEstimated: true,
      });
      continue;
    }

    if (snap.priceMinor === null || !Number.isSafeInteger(snap.priceMinor) || snap.priceMinor < 0 ||
        (snap.priceMinor === 0 && !grantIds.every(id => entById.get(id)?.isFree))) {
      if (touchesMissing) {
        hasIncompleteCoverage = true;
        warnings.push({
          offerId: offer.id,
          nameZh: offer.nameZh,
          reason: 'unpriced',
          reasonText: snap.conditionNote || '当前价格未知，未按 0 元处理。',
          storeUrl: offer.storeUrl,
        });
      }
      continue;
    }

    const isFreeClaim =
      snap.priceMinor === 0 &&
      grantIds.every((id) => Boolean(entById.get(id)?.isFree));

    const hasUnverifiedMembership = offer.grants.some(
      (g) => missingTargetSet.has(g.entitlementId) && !g.evidence.humanVerified,
    );

    solverOffers.push({
      id: offer.id,
      items: grantIds,
      kind: offer.offerKind,
      price: snap.priceMinor,
      requires: offer.requires, blockedBy:offer.blockedBy,
      region,
      currency: regionMeta.currency,
      available: true,
      verified: true,
    });
    infoById.set(offer.id, {
      offer,
      priceMinor: snap.priceMinor,
      initialPriceMinor: snap.initialPriceMinor,
      discountPercent: snap.discountPercent,
      currency: regionMeta.currency,
      isManual: false,
      isFreeClaim,
      fetchedAt: snap.fetchedAt,
      validUntil: snap.validUntil,
      promoEndsAt: snap.promoEndsAt,
      promoLabel: snap.promoLabel,
      sourceLabel: snap.sourceLabel,
      sourceUrl: snap.sourceUrl,
      isEstimated: snap.isEstimated || offer.purchaseEligibility === 'unverified',
      note: hasUnverifiedMembership
        ? `${snap.conditionNote ? snap.conditionNote + ' ' : ''}部分包含关系待人工复核。`
        : snap.conditionNote,
    });
  }

  return { solverOffers, infoById, warnings, hasIncompleteCoverage, usesManual };
}

function summarizePlanSteps(paidCount: number, freeCount: number): string {
  if (paidCount === 0 && freeCount === 0) return '你已拥有的内容已完全覆盖当前目标，无需追加购买。';
  if (paidCount === 0 && freeCount > 0) return `无需付费，还可免费领取 ${freeCount} 项附加内容。`;
  if (paidCount > 0 && freeCount > 0) return `购买 ${paidCount} 项，免费领取 ${freeCount} 项。`;
  return paidCount === 1 ? '购买 1 项即可补齐目标。' : `分 ${paidCount} 步购买，覆盖全部缺少内容。`;
}

function buildPlanObject(
  id: string,
  label: string,
  result: { cost: number; ids: string[]; stepPrices: number[]; exhaustive: boolean; extraItems: string[]; duplicateItems: string[] },
  infoById: Map<string, PricedOfferInfo>,
  missingIds: string[],
  region: StoreRegion,
  currency: CurrencyCode,
  primaryCost: number | null,
  hasIncompleteCoverage: boolean,
  isPrimary: boolean,
  hasPartialTrust: boolean,
  unconfirmedCount: number,
  customSummary?: string,
): ComputedPlan {
  const offers: PricedOfferInfo[] = [];
  let usesManual = false;
  let usesEstimated = false;
  let latestTs: string | undefined;

  for (const [i, offerId] of result.ids.entries()) {
    const info = infoById.get(offerId);
    if (!info) continue;
    offers.push({ ...info, priceMinor: result.stepPrices[i] });
    if (info.isManual) usesManual = true;
    if (info.isEstimated) usesEstimated = true;
    if (info.fetchedAt && (!latestTs || info.fetchedAt > latestTs)) {
      latestTs = info.fetchedAt;
    }
  }

  const paidOffers = offers.filter((o) => !o.isFreeClaim);
  const freeOffers = offers.filter((o) => o.isFreeClaim);
  const onlyFree = paidOffers.length === 0 && freeOffers.length > 0;

  // Directive #3: When exhaustive === false (resource cap hit), optimality is unproven!
  // FORBID advertising approximate solutions as "最低" / "最低价" / "估算最低".
  const optimalLabel = !isPrimary
    ? ''
    : !result.exhaustive
      ? '最优性未经证明（达到计算上限）'
      : unconfirmedCount > 0
        ? `含 ${unconfirmedCount} 项未确认 DLC（请先确认是否已购）`
        : onlyFree
          ? hasPartialTrust
            ? '仅缺免费项（部分版本内容待核实）'
            : '仅缺免费附加内容'
          : usesManual
            ? '含手动报价的可行方案'
            : hasPartialTrust || hasIncompleteCoverage
              ? usesEstimated
                ? '含未核实版本与结算页估算项'
                : '已知商品参考（含未核实或未知项）'
              : usesEstimated
                ? '估算参考（含集齐一套个性化结算项，以结算页为准）'
                : `已核实方案中最低（${REGION_CONFIG[region].label}）`;

  return {
    id,
    label,
    summary: customSummary ?? summarizePlanSteps(paidOffers.length, freeOffers.length),
    offerIds: result.ids,
    offers,
    paidOffers,
    freeOffers,
    totalMinor: result.cost,
    currency,
    coversTargetIds: missingIds,
    extraIds: result.extraItems,
    duplicateIds: result.duplicateItems,
    diffFromPrimaryMinor: primaryCost === null ? 0 : result.cost - primaryCost,
    usesManualQuote: usesManual,
    usesEstimatedPrice: usesEstimated,
    exhaustive: result.exhaustive,
    isOptimalLabel: optimalLabel,
    dataTimestamp: latestTs,
  };
}

export function buildRecommendation(
  game: GameRecord,
  region: StoreRegion,
  directOwnedIds: string[],
  targetIds: string[],
  manualQuotes: ManualQuotesMap = {},
  nowMs: number = Date.now(),
  options: { unknownOwnedIds?: string[] } = {},
): RecommendationReport {
  const regionMeta = REGION_CONFIG[region];
  const ownership = resolveEffectiveOwned(game, directOwnedIds);
  const effectiveOwnedSet = new Set(ownership.effectiveIds);
  const uniqueTarget = [...new Set(targetIds)];
  const missingIds = uniqueTarget.filter((id) => !effectiveOwnedSet.has(id));
  const missingSet = new Set(missingIds);
  const unknownSet = new Set(options.unknownOwnedIds ?? []);
  const unconfirmedTargetIds = missingIds.filter((id) => unknownSet.has(id));
  const hasUnconfirmed = unconfirmedTargetIds.length > 0;
  const entById = new Map(game.entitlements.map((e) => [e.id, e]));

  const hasPartialTrust =
    (game.catalogMode==='dynamic' && uniqueTarget.length===1 && uniqueTarget[0]===game.baseEntitlementId &&
      game.entitlements.some(e=>!e.isCrossGame && (e.category==='gameplay'||e.category==='season_pass'))) ||
    game.dataTrust === 'partial' || game.dataTrust === 'estimated' ||
    Boolean(game.unknownContents && game.unknownContents.length > 0) ||
    game.offers.some(
      (o) =>
        Boolean(o.contentsIncomplete) ||
        o.grants.length === 0 ||
        o.grants.some(
          (g) => !g.evidence.humanVerified && g.evidence.sourceLabel.includes('待人工核验补丁'),
        ),
    );

  if (missingIds.length === 0) {
    return {
      region,
      currency: regionMeta.currency,
      directOwnedIds: ownership.directIds,
      ownedIds: ownership.effectiveIds,
      derivedBy: ownership.derivedBy,
      targetIds: uniqueTarget,
      missingIds: [],
      alreadySatisfied: true,
      onlyFreeMissing: false,
      primary: {
        id: 'none',
        label: hasPartialTrust ? '已知项已齐' : '无需再买',
        summary: hasPartialTrust
          ? '已知内容已覆盖当前目标，但存在未核实版本或未知权益，请以 Steam 结算页为准。'
          : '你已拥有的内容已完全覆盖当前目标，无需追加购买。',
        offerIds: [],
        offers: [],
        paidOffers: [],
        freeOffers: [],
        totalMinor: 0,
        currency: regionMeta.currency,
        coversTargetIds: [],
        extraIds: [],
        duplicateIds: [],
        diffFromPrimaryMinor: 0,
        usesManualQuote: false,
        usesEstimatedPrice: false,
        exhaustive: true,
        isOptimalLabel: hasPartialTrust ? '含未核实内容' : '已拥有目标内容',
      },
      alternatives: [],
      warnings: [],
      hasIncompleteCoverage: hasPartialTrust,
      usesAnyManualQuote: false,
      unpricedTargetIds: [],
      unconfirmedTargetIds: [],
    };
  }

  const baseEval = getEffectiveSolverOffers(
    game,
    region,
    effectiveOwnedSet,
    missingSet,
    manualQuotes,
    nowMs,
  );
  const primaryRes = solveDetailed({
    catalogBase:game.storeScope?game.baseEntitlementId:undefined,
    owned: ownership.effectiveIds,
    target: uniqueTarget,
    region,
    currency: regionMeta.currency,
    offers: baseEval.solverOffers,
  });

  if (!primaryRes) {
    return {
      region,
      currency: regionMeta.currency,
      directOwnedIds: ownership.directIds,
      ownedIds: ownership.effectiveIds,
      derivedBy: ownership.derivedBy,
      targetIds: uniqueTarget,
      missingIds,
      alreadySatisfied: false,
      onlyFreeMissing: false,
      primary: null,
      alternatives: [],
      warnings: baseEval.warnings,
      hasIncompleteCoverage: true,
      usesAnyManualQuote: baseEval.usesManual,
      unpricedTargetIds: missingIds,
      unconfirmedTargetIds,
    };
  }

  const primaryPaidCount = primaryRes.ids.filter((id) => !baseEval.infoById.get(id)?.isFreeClaim).length;
  const primaryFreeIds = primaryRes.ids.filter((id) => baseEval.infoById.get(id)?.isFreeClaim);
  const onlyFreeMissing = primaryPaidCount === 0 && primaryFreeIds.length > 0;

  const freeNames = primaryFreeIds
    .map((id) => {
      const o = baseEval.infoById.get(id)?.offer;
      return o ? `《${o.nameZh.replace(/（免费.*）/, '').replace(/^Resident Evil 4\s+/, '')}》` : '';
    })
    .filter(Boolean)
    .join('、');

  const primary = buildPlanObject(
    'primary',
    onlyFreeMissing
      ? '免费领取'
      : hasUnconfirmed
        ? '待确认 DLC'
        : hasPartialTrust
          ? '已知参考'
          : !primaryRes.exhaustive
            ? '参考方案'
            : '推荐方案',
    primaryRes,
    baseEval.infoById,
    missingIds,
    region,
    regionMeta.currency,
    primaryRes.cost,
    baseEval.hasIncompleteCoverage || hasUnconfirmed,
    true,
    hasPartialTrust,
    unconfirmedTargetIds.length,
    onlyFreeMissing
      ? `无需付费，还可免费领取${freeNames}。`
      : hasUnconfirmed
        ? `目标中含 ${unconfirmedTargetIds.length} 项未确认是否已购的 DLC，暂按保守补全展示参考价；请先在下方确认以免重复购买。`
        : undefined,
  );

  // Never suggest paid alternatives when the only missing content is free
  // or when the primary search already hit the node budget (non-exhaustive).
  const alternatives: ComputedPlan[] = [];
  if (!onlyFreeMissing && primaryRes.exhaustive) {
    const seenKeys = new Set<string>([primaryRes.ids.slice().sort().join('|')]);

    // Precompute how many offers cover each missing target so we never re-run the solver
    // when skipping a unique-provider offer (which is guaranteed unreachable).
    const coverCountByTarget = new Map<string, number>();
    for (const tid of missingIds) coverCountByTarget.set(tid, 0);
    const itemsByOfferId = new Map<string, string[]>();
    for (const so of baseEval.solverOffers) {
      itemsByOfferId.set(so.id, so.items);
      for (const item of so.items) {
        if (coverCountByTarget.has(item)) {
          coverCountByTarget.set(item, coverCountByTarget.get(item)! + 1);
        }
      }
    }

    // Reuse baseEval.solverOffers and baseEval.infoById directly for all alternatives:
    // excluding offers has zero cross-offer side effects on remaining quotes/warnings!
    for (const skipId of primaryRes.ids) {
      if (alternatives.length >= 2) break;
      if (baseEval.infoById.get(skipId)?.isFreeClaim) continue;
      const skipItems = itemsByOfferId.get(skipId) ?? [];
      if (skipItems.some((item) => coverCountByTarget.get(item) === 1)) continue;
      const altOffers = baseEval.solverOffers.filter((so) => so.id !== skipId);
      const altRes = solveDetailed({
        catalogBase:game.storeScope?game.baseEntitlementId:undefined,
        owned: ownership.effectiveIds,
        target: uniqueTarget,
        region,
        currency: regionMeta.currency,
        offers: altOffers,
      });
      if (!altRes) continue;
      const key = altRes.ids.slice().sort().join('|');
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const skippedOffer = baseEval.infoById.get(skipId)?.offer ?? game.offers.find((o) => o.id === skipId);
      const extraText =
        altRes.extraItems.length > 0
          ? `额外包含 ${altRes.extraItems.length} 项内容`
          : '无额外附带内容';
      const summary = skippedOffer
        ? `不买「${skippedOffer.nameZh.replace(/（.*）/, '')}」时的替代组合，${extraText}。`
        : `另一种可覆盖目标的组合，${extraText}。`;

      alternatives.push(
        buildPlanObject(
          `alt-no-${skipId}`,
          alternatives.length === 0 ? '备选方案' : '其他方案',
          altRes,
          baseEval.infoById,
          missingIds,
          region,
          regionMeta.currency,
          primaryRes.cost,
          baseEval.hasIncompleteCoverage || hasUnconfirmed,
          false,
          hasPartialTrust,
          0,
          summary,
        ),
      );
    }

    if (alternatives.length < 2 && primaryRes.duplicateItems.length > 0) {
      const dupOffers = new Set<string>();
      for (const offer of game.offers) {
        if (offer.offerKind === 'fixed' && offer.grants.some((g) => effectiveOwnedSet.has(g.entitlementId))) {
          dupOffers.add(offer.id);
        }
      }
      if (dupOffers.size > 0) {
        const altOffers = baseEval.solverOffers.filter((so) => !dupOffers.has(so.id));
        const altRes = solveDetailed({
          catalogBase:game.storeScope?game.baseEntitlementId:undefined,
          owned: ownership.effectiveIds,
          target: uniqueTarget,
          region,
          currency: regionMeta.currency,
          offers: altOffers,
        });
        if (altRes) {
          const key = altRes.ids.slice().sort().join('|');
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            alternatives.push(
              buildPlanObject(
                'alt-no-dup',
                '不重复购买备选',
                altRes,
                baseEval.infoById,
                missingIds,
                region,
                regionMeta.currency,
                primaryRes.cost,
                baseEval.hasIncompleteCoverage || hasUnconfirmed,
                false,
                hasPartialTrust,
                0,
                '避开包含已拥有内容的固定套装，只补缺口。',
              ),
            );
          }
        }
      }
    }
  }

  const coveredAny = new Set<string>();
  for (const so of baseEval.solverOffers) {
    for (const item of so.items) coveredAny.add(item);
  }
  const unpricedTargetIds = missingIds.filter((id) => !coveredAny.has(id) && !entById.get(id)?.includes?.length);

  return {
    region,
    currency: regionMeta.currency,
    directOwnedIds: ownership.directIds,
    ownedIds: ownership.effectiveIds,
    derivedBy: ownership.derivedBy,
    targetIds: uniqueTarget,
    missingIds,
    alreadySatisfied: false,
    onlyFreeMissing,
    primary,
    alternatives,
    warnings: baseEval.warnings,
    hasIncompleteCoverage: baseEval.hasIncompleteCoverage || unpricedTargetIds.length > 0 || hasPartialTrust || hasUnconfirmed,
    usesAnyManualQuote: primary.usesManualQuote || alternatives.some((a) => a.usesManualQuote),
    unpricedTargetIds,
    unconfirmedTargetIds,
  };
}

export function getCategoryLabel(category: Entitlement['category']): string {
  switch (category) {
    case 'base':
      return '本体';
    case 'story':
      return '剧情扩展';
    case 'gameplay':
      return '玩法 / 地图 / 角色';
    case 'cosmetic_bundle':
      return '外观组合（含消耗品）';
    case 'cosmetic':
      return '纯外观';
    case 'audio_art':
      return '原声 / 美术';
    case 'consumable':
      return '消耗品 / 兑换券';
    case 'season_pass':
      return '升级 / 季票';
    default:
      return '未知';
  }
}

export function getBaseCardPriceInfo(game: GameRecord, region: StoreRegion): {
  label: string;
  priceMinor: number | null;
  currency: CurrencyCode;
} {
  const baseOffer =
    game.offers.find(
      (o) => o.isEditionPreset && o.grants.length === 1 && o.grants[0].entitlementId === game.baseEntitlementId,
    ) ?? game.offers.find((o) => o.grants.some((g) => g.entitlementId === game.baseEntitlementId));
  const snap = baseOffer?.prices[region];
  const isConsolidated = baseOffer?.nameZh.includes('决定版') || baseOffer?.nameEn.includes('Definitive Edition');
  return {
    label: isConsolidated ? '决定版' : '本体',
    priceMinor: currentQuote(snap, region, Date.now()) && (snap.priceMinor > 0 || game.entitlements.find(e=>e.id===game.baseEntitlementId)?.isFree) ? snap.priceMinor : null,
    currency: REGION_CONFIG[region].currency,
  };
}
