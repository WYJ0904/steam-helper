export type EntitlementCategory =
  | 'base'
  | 'story'
  | 'gameplay'
  | 'cosmetic'
  | 'cosmetic_bundle'
  | 'audio_art'
  | 'consumable'
  | 'season_pass'
  | 'unknown';

export type OfferKind = 'fixed' | 'together' | 'complete';

export type EditionTier =
  | 'demo'
  | 'partial'
  | 'base'
  | 'expansion'
  | 'dlc'
  | 'upgrade'
  | 'deluxe'
  | 'collection'
  | 'unknown';

export type DataTrustLevel = 'verified' | 'complete' | 'partial' | 'estimated';

export type ExpansionPlayability = 'standalone' | 'requires_base' | 'unverified';

export type PurchaseEligibilityStatus = 'verified_none' | 'verified_required' | 'unverified';

export type SteamEntityKind = 'app' | 'sub' | 'bundle';

export type StoreRegion = 'CN' | 'US' | 'JP' | 'HK' | 'TW' | 'GB' | 'EU';

export type CurrencyCode = 'CNY' | 'USD' | 'JPY' | 'HKD' | 'TWD' | 'GBP' | 'EUR';

export type GoalId =
  | 'story'
  | 'playable'
  | 'all_dlc'
  | 'custom';

export interface SavedGameSelection {
  ownedIds: string[];
  goal: GoalId;
  customTargetIds: string[];
  presetEditionId?: string;
  packSelections?:Record<string,string[]>;
  updatedAt: string;
}

export interface RegionInfo {
  code: StoreRegion;
  label: string;
  currency: CurrencyCode;
  cc: string;
  symbol: string;
}

export interface EvidenceRef {
  sourceUrl: string;
  sourceLabel: string;
  region: StoreRegion | 'ALL';
  verifiedAt: string; // ISO date or timestamp
  humanVerified: boolean;
  note?: string;
}

export interface StoreEntry {
  id: string;
  name: string;
  url: string;
  priceMinor: number | null;
  reason: string;
  validUntil?: string;
  originId?: number;
  group: 'currency' | 'season' | 'subscription' | 'unverified';
}
export interface StoreScope {
  /** Appdetails DLC identities, prior to auditable exclusions. */
  listedIds: number[];
  verifiedIds: number[];
  linkedIds?: number[];
  retryAt?: number;
  modesSource?: string;
  excluded: { appId: number; name: string; reason: string }[];
  otherOffers: StoreEntry[];
  launcherId?: number;
  requiresLauncher?: boolean;
  modes?: string[];
  /** Only set on the selector itself. Never submit the selector to checkout. */
  titles?: GameRecord[];
}
export interface Entitlement {
  /** Only confirmed products participate in automatic goals. */
  availability?: 'included' | 'direct' | 'unavailable' | 'upcoming' | 'timed';
  availabilityReason?: string;
  compatibleTitles?: number[];
  isPlayableComponent?: boolean;
  hasDistinctLicense?: boolean;
  isPreorder?: boolean;
  isBundleBonus?: boolean;
  isUnlisted?: boolean;
  id: string; // e.g., "app/2050650"
  appId?: number;
  nameZh: string;
  nameEn: string;
  category: EntitlementCategory;
  shortDesc?: string;
  includedInBase?: boolean;
  isFree?: boolean;
  isCrossGame?: boolean; // e.g., sibling game inside a trilogy bundle
  parentAppId?: number;
  /** Verified entitlements automatically covered when this entitlement (e.g. a Season Pass) is owned */
  includes?: string[];
  /** Sanitized explicit pass entries. Re-match after deferred DLC arrive. */
  inclusionList?: { entries: { key: string; story: boolean }[]; resolved: string[]; count: number };
  /** True when official store description confirms this season pass/pack includes story campaigns/expansions */
  containsStory?: boolean;
  /** True when content scope could not be fully verified from public Steam APIs */
  isIncomplete?: boolean;
  /** Whether this expansion/content can be played standalone without owning the base game */
  playability?: ExpansionPlayability;
  /** Explicitly false for standalone expansions that do NOT grant the base game's main campaign */
  grantsBaseCampaign?: boolean;
  /** Whether Steam purchase prerequisite status has been verified */
  purchaseEligibility?: PurchaseEligibilityStatus;
  evidence: EvidenceRef;
}

export interface OfferMembership {
  entitlementId: string;
  evidence: EvidenceRef;
}

export interface CompleteBundleItemPrice {
  packageId: number;
  entitlementIds: string[];
  priceMinor: number; // per-item discounted price with bundle discount applied
  basePriceMinor: number;
  finalPriceMinor: number;
  /** True when Steam lists this sub-item as 0/0/0 bundled inclusion (not standalone free) */
  isBundleIncludedZero?: boolean;
}

export interface PriceSnapshot {
  region: StoreRegion;
  currency: CurrencyCode;
  /** Integer minor units (fen/cents). Null if unknown or unavailable for purchase. */
  priceMinor: number | null;
  initialPriceMinor?: number | null;
  discountPercent?: number;
  sourceUrl: string;
  sourceLabel: string;
  fetchedAt: string; // ISO timestamp
  validUntil: string; // ISO timestamp
  promoEndsAt?: string; // ISO timestamp if on sale
  promoLabel?: string;
  purchasable: boolean;
  conditionNote?: string;
  /** For 'complete' bundles: per-item bundle-discounted prices returned by Steam data-ds-bundle-data */
  completeItems?: CompleteBundleItemPrice[];
  bundleDiscountPct?: number;
  /** True when price is a dynamic personalized estimate (e.g. complete-the-set bundle) */
  isEstimated?: boolean;
}

export interface Offer {
  /** Namespaced unique id, e.g. "sub/994065" or "bundle/31394" */
  id: string;
  entityKind: SteamEntityKind;
  steamId: number;
  nameZh: string;
  nameEn: string;
  offerKind: OfferKind;
  /** Distinguishes Free Demo / Partial chapter / Full base / Deluxe / Cross-game collection */
  editionTier?: EditionTier;
  /** True when package contents were only inferred as base app and extra DLCs need manual verification */
  contentsIncomplete?: boolean;
  /** Playability dimension for non-base expansions/packages */
  playability?: ExpansionPlayability;
  /** Explicitly false when a standalone expansion package does not grant the base game's main campaign */
  grantsBaseCampaign?: boolean;
  /** Whether purchase prerequisites (`requires`) are verified or conservatively unverified */
  purchaseEligibility?: PurchaseEligibilityStatus;
  /** If true, represents an edition players commonly already own (shown in ownership presets) */
  isEditionPreset?: boolean;
  /** Optional description for preset expansion */
  presetNote?: string;
  /** Entitlement IDs granted by this offer */
  grants: OfferMembership[];
  /** Prerequisite entitlement IDs required before purchase on Steam */
  requires: string[];
  /** No new app license if this item is owned. Check again after each purchase. */
  blockedBy?:string;
  /** Direct Steam store URL */
  storeUrl: string;
  /** If Steam page cannot directly add this exact sub/bundle, explain where to select it */
  purchaseNote?: string;
  /** Whether buying this fixed package while owning part of it is warned about (no extra copies) */
  warnsOnPartialOwned?: boolean;
  /** Exact pricing snapshots keyed by region */
  prices: Partial<Record<StoreRegion, PriceSnapshot>>;
}

export interface GameRecord {
  storeScope?: StoreScope;
  appId: number;
  slug: string;
  nameZh: string;
  nameEn: string;
  aliases: string[];
  developer: string;
  publisher: string;
  releaseDate: string;
  shortSummary: string;
  headerImage: string;
  imageAttribution: string;
  storeUrl: string;
  /** Version/catalog verification metadata */
  catalogVerifiedAt: string;
  supportedRegions: StoreRegion[];
  /** Base game entitlement ID */
  baseEntitlementId: string;
  /** Optional default hero highlight copy */
  highlightTag?: string;
  /** Notes explaining tricky edition or DLC facts (concise, factual) */
  caveats: string[];
  /** Marks dynamically synthesized catalog records vs human-curated pages */
  catalogMode?: 'curated' | 'dynamic';
  /** Overall data completeness & trustworthiness of this game's entitlement graph */
  dataTrust?: DataTrustLevel;
  /** Versions or DLCs whose contents/prices could not be completely verified */
  unknownContents?: string[];
  /** Unresolved Store evidence, preserved when merging later DLC batches. */
  evidenceGaps?: string[];
  /** Human-readable explanation when dataTrust is 'partial' or 'estimated' */
  incompleteReason?: string;
  /** True if Steam store page exposes a free demo / trial */
  hasDemo?: boolean;
  /** Remaining DLC AppIDs awaiting batched client loading */
  deferredDlcIds?: number[];
  /** DLC AppIDs whose batch fetch returned no record or failed (never silently dropped as loaded) */
  unresolvedDlcIds?: number[];
  /** Total DLC AppIDs discovered on Steam */
  totalDlcCount?: number;
  entitlements: Entitlement[];
  offers: Offer[];
}

export interface ManualQuoteEntry {
  /** Dynamic bundle prices apply only to this exact set of missing rights. */
  missingIds?:string[];
  region: StoreRegion;
  currency: CurrencyCode;
  priceMinor: number; // integer minor units
  updatedAt: string;
}

export type ManualQuotesMap = Record<string, ManualQuoteEntry>;
