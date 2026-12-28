export type SolverOfferKind = 'fixed' | 'together' | 'complete';

export interface CompleteQuote {
  missing: string[];
  price: number;
}

export interface DynamicCompleteGroup {
  items: string[];
  price: number;
}

export interface SolverOffer {
  id: string;
  items: string[];
  kind: SolverOfferKind;
  price: number | null;
  quotes?: CompleteQuote[];
  /**
   * Optional dynamic Complete-The-Set (CTS) item groups evaluated directly per ownedMask state.
   * Eliminates the exponential subset cliff on large bundles (>12 competing standalone offers)
   * without dropping optimal plans.
   */
  completeItems?: DynamicCompleteGroup[];
  /** Verified free entitlements inside this offer (enables strict zero-price CTS guard). */
  freeItems?: string[];
  requires?: string[];
  blockedBy?:string;
  region: string;
  currency: string;
  available?: boolean;
  expired?: boolean;
  verified?: boolean;
}

export interface SolverInput {
  owned: string[];
  target: string[];
  region: string;
  currency: string;
  offers: SolverOffer[];
  maxNodes?: number;
  catalogBase?: string;
  catalogBases?:string[];
}

export interface SolverResult {
  cost: number;
  ids: string[];
}

export interface DetailedSolverResult extends SolverResult {
  /** Per-step prices after earlier purchases in ids order. */
  stepPrices: number[];
  exhaustive: boolean;
  exploredNodes: number;
  extraItems: string[];
  duplicateItems: string[];
}
