import type { DetailedSolverResult, SolverInput, SolverOffer, SolverResult } from './types.js';

interface PathNode {
  parent: number;
  offerId: string;
}

interface QueueItem {
  f: number; // cost + admissible heuristic lower bound
  cost: number;
  steps: number;
  extra: number;
  mask: bigint;
  nodeId: number;
}

interface StateMetric {
  cost: number;
  steps: number;
  extra: number;
  nodeId: number;
}

function reconstructPath(nodeId: number, pathNodes: PathNode[]): string[] {
  const rev: string[] = [];
  let cur = nodeId;
  while (cur > 0) {
    const node = pathNodes[cur];
    rev.push(node.offerId);
    cur = node.parent;
  }
  rev.reverse();
  return rev;
}

function lexOf(nodeId: number, pathNodes: PathNode[]): string {
  return nodeId <= 0 ? '' : reconstructPath(nodeId, pathNodes).join('|');
}

class MinHeap {
  private data: QueueItem[] = [];
  private pathNodes: PathNode[];

  constructor(pathNodes: PathNode[]) {
    this.pathNodes = pathNodes;
  }

  get size(): number {
    return this.data.length;
  }

  push(item: QueueItem): void {
    this.data.push(item);
    this.siftUp(this.data.length - 1);
  }

  pop(): QueueItem | undefined {
    if (this.data.length === 0) return undefined;
    const top = this.data[0];
    const last = this.data.pop()!;
    if (this.data.length > 0) {
      this.data[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private isBetter(a: QueueItem, b: QueueItem): boolean {
    if (a.f !== b.f) return a.f < b.f;
    if (a.steps !== b.steps) return a.steps < b.steps;
    if (a.extra !== b.extra) return a.extra < b.extra;
    // Prefer higher realized cost (smaller h, closer to goal) on (f, steps, extra) ties
    if (a.cost !== b.cost) return a.cost > b.cost;
    return lexOf(a.nodeId, this.pathNodes) < lexOf(b.nodeId, this.pathNodes);
  }

  private siftUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.isBetter(this.data[i], this.data[parent])) break;
      [this.data[i], this.data[parent]] = [this.data[parent], this.data[i]];
      i = parent;
    }
  }

  private siftDown(idx: number): void {
    let i = idx;
    const n = this.data.length;
    while (true) {
      let smallest = i;
      const left = i * 2 + 1;
      const right = left + 1;
      if (left < n && this.isBetter(this.data[left], this.data[smallest])) smallest = left;
      if (right < n && this.isBetter(this.data[right], this.data[smallest])) smallest = right;
      if (smallest === i) break;
      [this.data[i], this.data[smallest]] = [this.data[smallest], this.data[i]];
      i = smallest;
    }
  }
}

function isBetterMetric(a: StateMetric, b: StateMetric, pathNodes: PathNode[]): boolean {
  if (a.cost !== b.cost) return a.cost < b.cost;
  if (a.steps !== b.steps) return a.steps < b.steps;
  if (a.extra !== b.extra) return a.extra < b.extra;
  return lexOf(a.nodeId, pathNodes) < lexOf(b.nodeId, pathNodes);
}

function popCount(mask: bigint): number {
  let count = 0;
  let m = mask;
  while (m > 0n) {
    m &= m - 1n;
    count++;
  }
  return count;
}

function bitIndices(mask: bigint): number[] {
  const out: number[] = [];
  let m = mask;
  let idx = 0;
  while (m > 0n) {
    if ((m & 1n) !== 0n) out.push(idx);
    m >>= 1n;
    idx++;
  }
  return out;
}

interface CompiledDynamicGroup {
  mask: bigint;
  itemIndices: number[];
  itemCount: number;
  price: number;
}

interface CompiledOffer {
  idx: number;
  offer: SolverOffer;
  itemMask: bigint;
  reqMask: bigint;
  itemCount: number;
  uniqueItems: string[];
  itemIndices: number[];
  isComplete: boolean;
  price: number; // for fixed/together; 0 placeholder for complete
  minQuotePrice: number; // min quote price for complete; price for fixed/together
  minQuoteUnitCost: number; // min (quote.price / quote.missing.length) for admissible A*
  quoteMaskMap: Map<bigint, number> | null;
  dynamicGroups: CompiledDynamicGroup[] | null;
  freeItemMask: bigint;
}

function compileOffer(
  offer: SolverOffer,
  input: SolverInput,
  indexOf: (id: string) => number,
): CompiledOffer | null {
  if (
    !offer ||
    offer.available === false ||
    offer.expired === true ||
    offer.verified === false
  ) {
    return null;
  }
  if (offer.region !== input.region || offer.currency !== input.currency) {
    return null;
  }

  const uniqueItems = [...new Set(offer.items)];
  if (uniqueItems.length === 0) return null;

  let itemMask = 0n;
  const itemIndices: number[] = [];
  for (const id of uniqueItems) {
    const bitIdx = indexOf(id);
    itemIndices.push(bitIdx);
    itemMask |= 1n << BigInt(bitIdx);
  }

  let reqMask = 0n;
  for (const req of offer.requires ?? []) {
    reqMask |= 1n << BigInt(indexOf(req));
  }

  if (offer.kind === 'complete') {
    // NEW-04 (P1): Support exact dynamic Complete-The-Set item groups directly inside A*.
    // Eliminates the >12 variable-class truncation cliff completely!
    let freeItemMask = 0n;
    for (const fid of offer.freeItems ?? []) {
      freeItemMask |= 1n << BigInt(indexOf(fid));
    }

    if (Array.isArray(offer.completeItems) && offer.completeItems.length > 0) {
      const dynamicGroups: CompiledDynamicGroup[] = [];
      let coveredMask = 0n;
      let minQuotePrice = Infinity;
      let minQuoteUnitCost = Infinity;
      let validGroups = true;

      for (const g of offer.completeItems) {
        if (!g || !Array.isArray(g.items) || g.items.length === 0) {
          validGroups = false;
          break;
        }
        if (!Number.isSafeInteger(g.price) || g.price < 0) {
          validGroups = false;
          break;
        }
        let gMask = 0n;
        const gIndices: number[] = [];
        for (const id of g.items) {
          const bitIdx = indexOf(id);
          const bit = 1n << BigInt(bitIdx);
          if ((gMask & bit) === 0n) {
            gMask |= bit;
            gIndices.push(bitIdx);
          }
        }
        if (gIndices.length === 0) {
          validGroups = false;
          break;
        }
        coveredMask |= gMask;
        dynamicGroups.push({
          mask: gMask,
          itemIndices: gIndices,
          itemCount: gIndices.length,
          price: g.price,
        });
        if (g.price < minQuotePrice) minQuotePrice = g.price;
        const unit = g.price / gIndices.length;
        if (unit < minQuoteUnitCost) minQuoteUnitCost = unit;
      }

      // Every item granted by the offer must be covered by completeItems
      if (validGroups && dynamicGroups.length > 0 && (coveredMask & itemMask) === itemMask) {
        return {
          idx: 0,
          offer,
          itemMask,
          reqMask,
          itemCount: uniqueItems.length,
          uniqueItems,
          itemIndices,
          isComplete: true,
          price: 0,
          minQuotePrice: Number.isFinite(minQuotePrice) ? minQuotePrice : 0,
          minQuoteUnitCost: Number.isFinite(minQuoteUnitCost) ? minQuoteUnitCost : 0,
          quoteMaskMap: null,
          dynamicGroups,
          freeItemMask,
        };
      }
    }

    if (!Array.isArray(offer.quotes) || offer.quotes.length === 0) return null;
    const quoteMaskMap = new Map<bigint, number>();
    let minQuotePrice = Infinity;
    let minQuoteUnitCost = Infinity;
    for (const q of offer.quotes) {
      if (!Number.isSafeInteger(q.price) || q.price < 0) continue;
      if (!Array.isArray(q.missing) || q.missing.length === 0) continue;
      let qMask = 0n;
      let uniqCount = 0;
      for (let i = 0; i < q.missing.length; i++) {
        const bit = 1n << BigInt(indexOf(q.missing[i]));
        if ((qMask & bit) === 0n) {
          qMask |= bit;
          uniqCount++;
        }
      }
      if (uniqCount === 0) continue;
      quoteMaskMap.set(qMask, q.price);
      if (q.price < minQuotePrice) minQuotePrice = q.price;
      const unit = q.price / uniqCount;
      if (unit < minQuoteUnitCost) minQuoteUnitCost = unit;
    }
    if (quoteMaskMap.size === 0) return null;
    return {
      idx: 0,
      offer,
      itemMask,
      reqMask,
      itemCount: uniqueItems.length,
      uniqueItems,
      itemIndices,
      isComplete: true,
      price: 0,
      minQuotePrice,
      minQuoteUnitCost,
      quoteMaskMap,
      dynamicGroups: null,
      freeItemMask,
    };
  }

  if (typeof offer.price !== 'number' || !Number.isSafeInteger(offer.price) || offer.price < 0) {
    return null;
  }

  return {
    idx: 0,
    offer,
    itemMask,
    reqMask,
    itemCount: uniqueItems.length,
    uniqueItems,
    itemIndices,
    isComplete: false,
    price: offer.price,
    minQuotePrice: offer.price,
    minQuoteUnitCost: offer.price / uniqueItems.length,
    quoteMaskMap: null,
    dynamicGroups: null,
    freeItemMask: 0n,
  };
}

function evaluateTransition(
  co: CompiledOffer,
  ownedMask: bigint,
): { nextMask: bigint; price: number; addedMask: bigint } | null {
  if ((co.reqMask & ownedMask) !== co.reqMask) return null;

  const addedMask = co.itemMask & ~ownedMask;
  if (addedMask === 0n) return null;

  if (co.offer.kind === 'together') {
    if ((co.itemMask & ownedMask) !== 0n) return null;
  }

  let price: number | undefined;
  if (co.isComplete) {
    if (co.dynamicGroups) {
      let sum = 0;
      const unowned = ~ownedMask;
      for (let i = 0; i < co.dynamicGroups.length; i++) {
        const g = co.dynamicGroups[i];
        if ((g.mask & unowned) !== 0n) {
          sum += g.price;
        }
      }
      // IRONCLAD BUG-07 guard for dynamic CTS: forbid ¥0.00 unless every newly granted item is verified free!
      if (sum === 0 && (addedMask & ~co.freeItemMask) !== 0n) {
        return null;
      }
      price = sum;
    } else {
      // O(1) exact subset lookup via bigint mask (zero array/sort/string alloc!)
      price = co.quoteMaskMap?.get(addedMask);
    }
  } else {
    price = co.price;
  }

  if (price === undefined || !Number.isSafeInteger(price) || price < 0) {
    return null;
  }

  return {
    nextMask: ownedMask | addedMask,
    price,
    addedMask,
  };
}

function verifyFeasiblePlan(
  ids: string[],
  expectedCost: number,
  initialMask: bigint,
  targetMask: bigint,
  allCompiled: CompiledOffer[],
): boolean {
  const byId = new Map(allCompiled.map((c) => [c.offer.id, c]));
  let mask = initialMask;
  let total = 0;
  for (const id of ids) {
    const co = byId.get(id);
    if (!co) return false;
    const tr = evaluateTransition(co, mask);
    if (!tr) return false;
    mask = tr.nextMask;
    total += tr.price;
  }
  return (mask & targetMask) === targetMask && total === expectedCost;
}

function isTargetReachable(
  compiled: CompiledOffer[],
  initialMask: bigint,
  targetMask: bigint,
): boolean {
  let reachable = initialMask;
  let changed = true;
  while (changed) {
    if ((reachable & targetMask) === targetMask) return true;
    changed = false;
    for (const co of compiled) {
      if ((co.reqMask & reachable) !== co.reqMask) continue;
      if (co.offer.kind === 'together' && (co.itemMask & initialMask) !== 0n) continue;
      const next = reachable | co.itemMask;
      if (next !== reachable) {
        reachable = next;
        changed = true;
      }
    }
  }
  return (reachable & targetMask) === targetMask;
}

/**
 * Sound backwards relevance + strict dominance pruning.
 * CRITICAL: For every relevant `complete` offer, ALL of its unowned items
 * (and transitively all ways to obtain them, including prerequisites!) are added
 * to `needed`, because owning ANY item inside a `complete` bundle can unlock
 * a missing-subset quote or reduce its total cost.
 */
function pruneRedundantOffers(
  offers: CompiledOffer[],
  ownedMask: bigint,
  targetMask: bigint,
): CompiledOffer[] {
  const usable = offers.filter((co) => {
    if ((co.itemMask & ~ownedMask) === 0n) return false;
    if (co.offer.kind === 'together' && (co.itemMask & ownedMask) !== 0n) return false;
    return true;
  });

  let needed = targetMask & ~ownedMask;
  const relevant = new Array<boolean>(usable.length).fill(false);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let i = 0; i < usable.length; i++) {
      if (relevant[i]) continue;
      const co = usable[i];
      if ((co.itemMask & needed) !== 0n) {
        relevant[i] = true;
        let nextNeeded = needed | (co.reqMask & ~ownedMask);
        // Any unowned item inside a complete offer can unlock a quote or lower its price!
        if (co.isComplete) {
          nextNeeded |= co.itemMask & ~ownedMask;
        }
        if (nextNeeded !== needed) {
          needed = nextNeeded;
          expanded = true;
        }
      }
    }
  }

  const kept = usable.filter((_, i) => relevant[i]);

  // Strict price-only dominance pruning for fixed offers with identical itemMask and subset reqMask.
  // (Do NOT prune on equal price by id string, since `|` vs `-` can change multi-step lex order.)
  const dominated = new Array<boolean>(kept.length).fill(false);
  for (let i = 0; i < kept.length; i++) {
    if (dominated[i] || kept[i].offer.kind !== 'fixed') continue;
    for (let j = 0; j < kept.length; j++) {
      if (i === j || dominated[j] || kept[j].offer.kind !== 'fixed') continue;
      if (kept[i].itemMask !== kept[j].itemMask) continue;
      if ((kept[i].reqMask & kept[j].reqMask) !== kept[i].reqMask) continue;
      if (kept[i].price < kept[j].price) {
        dominated[j] = true;
      }
    }
  }

  return kept.filter((_, i) => !dominated[i]);
}

/**
 * Exact fixed-point extraction of uniquely forced fixed offers.
 * Only forces an offer `co` when:
 *   1) `co` is `fixed` and is the UNIQUE remaining offer covering some missing target bit,
 *   2) all prerequisites of `co` are already satisfied in `ownedMask`,
 *   3) `co.itemMask` does NOT overlap ANY remaining `together` or `complete` offer
 *      (so forcing `co` earlier can never block a together bundle or alter a complete quote).
 */
function extractForcedUniqueOffers(
  offers: CompiledOffer[],
  initialOwned: bigint,
  initialTarget: bigint,
): {
  forcedIds: string[];
  forcedCost: number;
  ownedMask: bigint;
  effectiveTarget: bigint;
  remaining: CompiledOffer[];
} {
  let ownedMask = initialOwned;
  let effectiveTarget = initialTarget;
  const forcedIds: string[] = [];
  let forcedCost = 0;
  let remaining = pruneRedundantOffers(offers, ownedMask, effectiveTarget);

  let progress = true;
  while (progress) {
    progress = false;
    const remTarget = effectiveTarget & ~ownedMask;
    if (remTarget === 0n) break;

    const remTargetBits = bitIndices(remTarget);
    let nonFixedMask = 0n;
    for (const co of remaining) {
      if (co.offer.kind !== 'fixed') nonFixedMask |= co.itemMask;
    }

    const toForce: CompiledOffer[] = [];
    const forcedSet = new Set<CompiledOffer>();
    let targetExpanded = false;

    for (const bitIdx of remTargetBits) {
      const bit = 1n << BigInt(bitIdx);
      let unique: CompiledOffer | null = null;
      let count = 0;
      for (const co of remaining) {
        if ((co.itemMask & bit) !== 0n) {
          unique = co;
          count++;
          if (count > 1) break;
        }
      }
      if (count !== 1 || !unique) continue;

      const missingReq = unique.reqMask & ~ownedMask;
      if (missingReq !== 0n) {
        const nextTarget = effectiveTarget | missingReq;
        if (nextTarget !== effectiveTarget) {
          effectiveTarget = nextTarget;
          targetExpanded = true;
        }
        continue;
      }

      // NEW-09 fix: Defer forcing `unique` ONLY when some dependent offer `dep` requires an item
      // inside `unique.itemMask` AND `dep` overlaps with another remaining offer (meaning forcing
      // `unique` eagerly could change lex tie-breaking between `dep` and its competitor, as in Trial #820).
      // Pure independent unlock chains (e.g. base + 38 unique DLCs) still force immediately in 0ms!
      let hasCompetingDependent = false;
      for (let di = 0; di < remaining.length && !hasCompetingDependent; di++) {
        const dep = remaining[di];
        if (dep === unique || (dep.reqMask & unique.itemMask) === 0n) continue;
        for (let oi = 0; oi < remaining.length; oi++) {
          const other = remaining[oi];
          if (other === dep || other === unique) continue;
          if ((other.itemMask & dep.itemMask & ~ownedMask) !== 0n) {
            hasCompetingDependent = true;
            break;
          }
        }
      }

      if (
        unique.offer.kind === 'fixed' &&
        (unique.itemMask & nonFixedMask) === 0n &&
        !hasCompetingDependent &&
        !forcedSet.has(unique)
      ) {
        forcedSet.add(unique);
        toForce.push(unique);
      }
    }

    if (toForce.length > 0) {
      toForce.sort((a, b) => (a.offer.id < b.offer.id ? -1 : a.offer.id > b.offer.id ? 1 : 0));
      for (const co of toForce) {
        if ((co.itemMask & ~ownedMask) === 0n) continue;
        forcedIds.push(co.offer.id);
        forcedCost += co.price;
        ownedMask |= co.itemMask;
      }
      remaining = pruneRedundantOffers(remaining, ownedMask, effectiveTarget);
      progress = true;
    } else if (targetExpanded) {
      remaining = pruneRedundantOffers(remaining, ownedMask, effectiveTarget);
      progress = true;
    }
  }

  return { forcedIds, forcedCost, ownedMask, effectiveTarget, remaining };
}

function greedyRun(
  compiled: CompiledOffer[],
  initialMask: bigint,
  targetMask: bigint,
  preferNonBlocking = false,
): { cost: number; ids: string[] } | null {
  let mask = initialMask;
  let cost = 0;
  const path: string[] = [];
  const maxSteps = Math.max(16, compiled.length + 4);

  for (let step = 0; step < maxSteps; step++) {
    if ((mask & targetMask) === targetMask) {
      return { cost, ids: path };
    }
    const remainingTarget = targetMask & ~mask;
    let best: {
      co: CompiledOffer;
      nextMask: bigint;
      price: number;
      ratio: number;
      gainedTarget: number;
    } | null = null;
    for (const co of compiled) {
      const tr = evaluateTransition(co, mask);
      if (!tr) continue;
      const gainedTarget = popCount(tr.addedMask & remainingTarget);
      const isUsefulUnlock = gainedTarget > 0 || (preferNonBlocking && co.offer.kind !== 'fixed');
      const scoreGain = gainedTarget > 0 ? gainedTarget : isUsefulUnlock ? 0.01 : 0.0001;
      const ratio = tr.price / scoreGain;
      if (
        !best ||
        (gainedTarget > 0 && best.gainedTarget === 0) ||
        ((gainedTarget > 0) === (best.gainedTarget > 0) && ratio < best.ratio)
      ) {
        best = { co, nextMask: tr.nextMask, price: tr.price, ratio, gainedTarget };
      }
    }
    if (!best) return null;
    mask = best.nextMask;
    cost += best.price;
    path.push(best.co.offer.id);
  }
  return null;
}

function findBestGreedy(
  compiled: CompiledOffer[],
  initialMask: bigint,
  targetMask: bigint,
  allCompiled: CompiledOffer[],
): { cost: number; ids: string[] } | null {
  const candidates = [
    greedyRun(compiled, initialMask, targetMask, false),
    greedyRun(compiled, initialMask, targetMask, true),
  ].filter((c): c is { cost: number; ids: string[] } => c !== null);

  let best: { cost: number; ids: string[] } | null = null;
  for (const c of candidates) {
    if (!verifyFeasiblePlan(c.ids, c.cost, initialMask, targetMask, allCompiled)) continue;
    if (!best || c.cost < best.cost) best = c;
  }
  return best;
}

function reindexOffers(offers: CompiledOffer[]): CompiledOffer[] {
  return offers.map((co, idx) => ({ ...co, idx }));
}

interface MultiTargetRef {
  multiIdx: number;
  price: number;
}

interface HeuristicContext {
  targetMask: bigint;
  targetBits: bigint[];
  staticBestUnit: number[];
  multiByTarget: MultiTargetRef[][];
  multiOffers: CompiledOffer[];
  gainCache: number[];
}

function buildHeuristicContext(
  compiled: CompiledOffer[],
  remTargetMask: bigint,
): HeuristicContext {
  const targetIndices = bitIndices(remTargetMask);
  const targetBits = targetIndices.map((idx) => 1n << BigInt(idx));
  const multiOffers: CompiledOffer[] = [];
  const multiIdxMap = new Map<CompiledOffer, number>();

  for (const co of compiled) {
    if (!co.isComplete && co.itemCount > 1) {
      multiIdxMap.set(co, multiOffers.length);
      multiOffers.push(co);
    }
  }

  const staticBestUnit: number[] = [];
  const multiByTarget: MultiTargetRef[][] = [];

  for (let ti = 0; ti < targetBits.length; ti++) {
    const bit = targetBits[ti];
    let bestStatic = Infinity;
    const multis: MultiTargetRef[] = [];
    for (const co of compiled) {
      if ((co.itemMask & bit) === 0n) continue;
      if (co.isComplete) {
        if (co.dynamicGroups) {
          // Admissible per-target lower bound: min(g.price / |g.items|) over dynamic groups covering `bit`
          for (let gi = 0; gi < co.dynamicGroups.length; gi++) {
            const g = co.dynamicGroups[gi];
            if ((g.mask & bit) === 0n) continue;
            const unit = g.price / g.itemCount;
            if (unit < bestStatic) bestStatic = unit;
          }
        } else if (co.minQuoteUnitCost < bestStatic) {
          bestStatic = co.minQuoteUnitCost;
        }
      } else if (co.itemCount === 1) {
        if (co.price < bestStatic) bestStatic = co.price;
      } else {
        multis.push({ multiIdx: multiIdxMap.get(co)!, price: co.price });
      }
    }
    staticBestUnit.push(bestStatic);
    multiByTarget.push(multis);
  }

  return {
    targetMask: remTargetMask,
    targetBits,
    staticBestUnit,
    multiByTarget,
    multiOffers,
    gainCache: new Array<number>(multiOffers.length).fill(0),
  };
}

function computeHeuristic(mask: bigint, hCtx: HeuristicContext): number {
  const rem = hCtx.targetMask & ~mask;
  if (rem === 0n) return 0;

  // Only compute popCount for multi-item fixed/together offers (single-item & complete are O(1) static!)
  const { multiOffers, gainCache, targetBits, staticBestUnit, multiByTarget } = hCtx;
  for (let i = 0; i < multiOffers.length; i++) {
    const inter = multiOffers[i].itemMask & rem;
    gainCache[i] = inter === 0n ? 0 : popCount(inter);
  }

  let sum = 0;
  for (let ti = 0; ti < targetBits.length; ti++) {
    if ((rem & targetBits[ti]) === 0n) continue;
    let bestUnit = staticBestUnit[ti];
    const multis = multiByTarget[ti];
    for (let j = 0; j < multis.length; j++) {
      const ref = multis[j];
      const gain = gainCache[ref.multiIdx];
      if (gain === 0) continue;
      const unit = ref.price / gain;
      if (unit < bestUnit) bestUnit = unit;
    }
    if (!Number.isFinite(bestUnit)) return Number.MAX_SAFE_INTEGER;
    sum += bestUnit;
  }

  return sum <= 0 ? 0 : Math.max(0, Math.floor(sum - 1e-7));
}

function compareIdArraysLex(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * BUG-16 fix: Reorders the chosen optimal offer set into the lexicographically smallest
 * valid purchase sequence that preserves exact prerequisites, `together` blocks,
 * `complete` quotes, and identical total cost (`verifyFeasiblePlan === true`).
 */
function canonicalizePlanOrder(
  ids: string[],
  expectedCost: number,
  initialMask: bigint,
  targetMask: bigint,
  allCompiled: CompiledOffer[],
): string[] {
  if (ids.length <= 1) return ids;
  const byId = new Map(allCompiled.map((c) => [c.offer.id, c]));
  const items: CompiledOffer[] = [];
  for (const id of ids) {
    const co = byId.get(id);
    if (!co) return ids;
    items.push(co);
  }
  const sorted = items.slice().sort((a, b) => (a.offer.id < b.offer.id ? -1 : a.offer.id > b.offer.id ? 1 : 0));
  const hasOrderSensitive = sorted.some((co) => co.isComplete || co.offer.kind === 'together');

  let candidate: string[] | null = null;

  if (hasOrderSensitive && sorted.length <= 12) {
    // Exact lexicographically-first backtracking search over the chosen subset (fast: k <= 12)
    const used = new Array<boolean>(sorted.length).fill(false);
    const chosen: string[] = [];
    const failedStates = new Set<string>();

    const dfs = (state: bigint, accCost: number, depth: number): boolean => {
      if (depth === sorted.length) {
        return accCost === expectedCost && (state & targetMask) === targetMask;
      }
      const memoKey = `${used.map((u) => (u ? '1' : '0')).join('')}:${accCost}`;
      if (failedStates.has(memoKey)) return false;

      for (let i = 0; i < sorted.length; i++) {
        if (used[i]) continue;
        const tr = evaluateTransition(sorted[i], state);
        if (!tr) continue;
        const nextCost = accCost + tr.price;
        if (nextCost > expectedCost) continue;
        used[i] = true;
        chosen.push(sorted[i].offer.id);
        if (dfs(tr.nextMask, nextCost, depth + 1)) return true;
        chosen.pop();
        used[i] = false;
      }
      failedStates.add(memoKey);
      return false;
    };

    if (dfs(initialMask, 0, 0)) {
      candidate = chosen;
    }
  } else {
    // Lexicographically-smallest Kahn/greedy topological ordering for fixed-only or large subsets
    const remaining = sorted.slice();
    const out: string[] = [];
    let state = initialMask;
    while (remaining.length > 0) {
      let pickedIdx = -1;
      for (let i = 0; i < remaining.length; i++) {
        if (evaluateTransition(remaining[i], state) !== null) {
          pickedIdx = i;
          break;
        }
      }
      if (pickedIdx === -1) break;
      const picked = remaining.splice(pickedIdx, 1)[0];
      const tr = evaluateTransition(picked, state)!;
      state = tr.nextMask;
      out.push(picked.offer.id);
    }
    if (out.length === sorted.length) {
      candidate = out;
    }
  }

  if (
    candidate &&
    compareIdArraysLex(candidate, ids) < 0 &&
    verifyFeasiblePlan(candidate, expectedCost, initialMask, targetMask, allCompiled)
  ) {
    return candidate;
  }
  return ids;
}

function buildDetailedResult(
  cost: number,
  ids: string[],
  initialMask: bigint,
  targetMask: bigint,
  allCompiled: CompiledOffer[],
  exhaustive: boolean,
  exploredNodes: number,
): DetailedSolverResult {
  const canonicalIds = canonicalizePlanOrder(ids, cost, initialMask, targetMask, allCompiled);
  const byId = new Map(allCompiled.map((c) => [c.offer.id, c]));
  let state = initialMask;
  const extraSet = new Set<string>();
  const duplicateSet = new Set<string>();
  const neededUniverse = targetMask | initialMask;

  for (const id of canonicalIds) {
    const co = byId.get(id);
    if (!co) continue;
    for (let i = 0; i < co.uniqueItems.length; i++) {
      const bit = 1n << BigInt(co.itemIndices[i]);
      if ((state & bit) !== 0n) {
        duplicateSet.add(co.uniqueItems[i]);
      } else if ((neededUniverse & bit) === 0n) {
        extraSet.add(co.uniqueItems[i]);
      }
    }
    state |= co.itemMask;
  }

  return {
    cost,
    ids: canonicalIds,
    exhaustive,
    exploredNodes,
    extraItems: [...extraSet],
    duplicateItems: [...duplicateSet],
  };
}

/**
 * Pure exact solver with sound pre-reductions, admissible A* branch-and-bound,
 * compact parent-pointer paths, and hard memory caps on queue/visited/path pools.
 * Minimizes: (totalCost, stepCount, extraUnneededItemsCount, lexOfferIds).
 * Guarantees zero hallucinated prices and respects exact prerequisites,
 * together-blocks, complete-your-collection exact-missing quotes (including non-target
 * items that unlock or discount quotes!), and fixed-pack rules.
 * If node/queue/state budget is exceeded, returns a verified feasible non-exhaustive plan
 * (exhaustive=false), never falsely claiming unreachable or optimal.
 */
export function solveDetailed(input: SolverInput): DetailedSolverResult | null {
  const idToIndex = new Map<string, number>();
  const indexOf = (id: string): number => {
    const existing = idToIndex.get(id);
    if (existing !== undefined) return existing;
    const next = idToIndex.size;
    idToIndex.set(id, next);
    return next;
  };

  let initialMask = 0n;
  for (const id of new Set(input.owned)) {
    initialMask |= 1n << BigInt(indexOf(id));
  }

  let targetMask = 0n;
  for (const id of new Set(input.target)) {
    targetMask |= 1n << BigInt(indexOf(id));
  }

  if ((initialMask & targetMask) === targetMask) {
    return {
      cost: 0,
      ids: [],
      exhaustive: true,
      exploredNodes: 0,
      extraItems: [],
      duplicateItems: [],
    };
  }

  const allCompiled: CompiledOffer[] = [];
  for (const offer of input.offers) {
    const co = compileOffer(offer, input, indexOf);
    if (co) allCompiled.push(co);
  }
  if (allCompiled.length === 0) return null;

  // Stage 1: Exact reachability fail-fast
  if (!isTargetReachable(allCompiled, initialMask, targetMask)) {
    return null;
  }

  // Stage 2 + 3: Sound relevance (including ALL complete-bundle items!) + strict dominance + safe unique extraction
  let forced = extractForcedUniqueOffers(allCompiled, initialMask, targetMask);
  let forcedIds = forced.forcedIds;
  let forcedCost = forced.forcedCost;
  let startMask = forced.ownedMask;
  let activeTarget = forced.effectiveTarget;
  let activeOffers = forced.remaining;

  if ((startMask & activeTarget) === activeTarget) {
    return buildDetailedResult(forcedCost, forcedIds, initialMask, targetMask, allCompiled, true, 0);
  }
  if (!isTargetReachable(activeOffers, startMask, activeTarget)) {
    return null;
  }

  // Stage 4a: Verified feasible greedy upper bound to prune strictly overpriced offers
  const greedyInit = findBestGreedy(activeOffers, startMask, activeTarget, allCompiled);
  let bestFallback: { cost: number; ids: string[] } | null = greedyInit
    ? { cost: forcedCost + greedyInit.cost, ids: [...forcedIds, ...greedyInit.ids] }
    : null;
  let upperBound = greedyInit ? greedyInit.cost : Infinity;

  if (Number.isFinite(upperBound)) {
    const boundedOffers = activeOffers.filter((co) => co.minQuotePrice <= upperBound);
    if (boundedOffers.length < activeOffers.length) {
      const forced2 = extractForcedUniqueOffers(boundedOffers, startMask, activeTarget);
      forcedIds = [...forcedIds, ...forced2.forcedIds];
      forcedCost += forced2.forcedCost;
      startMask = forced2.ownedMask;
      activeTarget = forced2.effectiveTarget;
      activeOffers = forced2.remaining;

      if ((startMask & activeTarget) === activeTarget) {
        return buildDetailedResult(forcedCost, forcedIds, initialMask, targetMask, allCompiled, true, 0);
      }
      if (!isTargetReachable(activeOffers, startMask, activeTarget)) {
        return bestFallback && verifyFeasiblePlan(bestFallback.ids, bestFallback.cost, initialMask, targetMask, allCompiled)
          ? buildDetailedResult(bestFallback.cost, bestFallback.ids, initialMask, targetMask, allCompiled, false, 0)
          : null;
      }
    }
  }

  const greedyReduced = findBestGreedy(activeOffers, startMask, activeTarget, allCompiled);
  if (greedyReduced && greedyReduced.cost < upperBound) {
    upperBound = greedyReduced.cost;
    bestFallback = { cost: forcedCost + greedyReduced.cost, ids: [...forcedIds, ...greedyReduced.ids] };
  }

  // Stage 4b: Memory-bounded admissible A* search with compact parent-pointer paths & bigint Map keys
  const compiled = reindexOffers(activeOffers);
  const remTargetMask = activeTarget & ~startMask;
  const hCtx = buildHeuristicContext(compiled, remTargetMask);

  const maxNodes = input.maxNodes ?? 60000;
  // Independent hard caps on queue, visited states, and path-node pool to prevent OOM on dense DLC graphs
  const maxQueue = Math.max(4096, Math.min(100000, maxNodes * 2));
  const maxStates = Math.max(4096, Math.min(100000, maxNodes * 2));
  const maxPathNodes = Math.max(4096, Math.min(150000, maxNodes * 3));

  const pathNodes: PathNode[] = [{ parent: -1, offerId: '' }];
  const heap = new MinHeap(pathNodes);
  const bestByState = new Map<bigint, StateMetric>();
  const startH = computeHeuristic(startMask, hCtx);

  heap.push({
    f: startH,
    cost: 0,
    steps: 0,
    extra: 0,
    mask: startMask,
    nodeId: 0,
  });
  bestByState.set(startMask, { cost: 0, steps: 0, extra: 0, nodeId: 0 });

  let explored = 0;

  const returnNonExhaustive = () => {
    if (
      bestFallback &&
      verifyFeasiblePlan(bestFallback.ids, bestFallback.cost, initialMask, targetMask, allCompiled)
    ) {
      return buildDetailedResult(
        bestFallback.cost,
        bestFallback.ids,
        initialMask,
        targetMask,
        allCompiled,
        false,
        explored,
      );
    }
    return null;
  };

  while (heap.size > 0) {
    const cur = heap.pop()!;
    explored++;
    if (explored > maxNodes) {
      return returnNonExhaustive();
    }

    const recorded = bestByState.get(cur.mask);
    if (
      recorded &&
      isBetterMetric(
        recorded,
        { cost: cur.cost, steps: cur.steps, extra: cur.extra, nodeId: cur.nodeId },
        pathNodes,
      )
    ) {
      continue;
    }

    if ((cur.mask & activeTarget) === activeTarget) {
      const fullIds = [...forcedIds, ...reconstructPath(cur.nodeId, pathNodes)];
      return buildDetailedResult(
        forcedCost + cur.cost,
        fullIds,
        initialMask,
        targetMask,
        allCompiled,
        true,
        explored,
      );
    }

    for (let i = 0; i < compiled.length; i++) {
      const co = compiled[i];
      const tr = evaluateTransition(co, cur.mask);
      if (!tr) continue;

      const nextCost = cur.cost + tr.price;
      if (nextCost > upperBound) continue;

      const addedExtra = popCount(tr.addedMask & ~activeTarget);
      const nextSteps = cur.steps + 1;
      const nextExtra = cur.extra + addedExtra;

      const prev = bestByState.get(tr.nextMask);
      if (prev) {
        if (prev.cost < nextCost) continue;
        if (prev.cost === nextCost && prev.steps < nextSteps) continue;
        if (prev.cost === nextCost && prev.steps === nextSteps && prev.extra < nextExtra) continue;
      }

      const nextH = computeHeuristic(tr.nextMask, hCtx);
      const nextF = nextCost + nextH;
      if (nextF > upperBound) continue;

      // Enforce hard memory caps BEFORE allocating queue/state/path entries
      if (
        pathNodes.length >= maxPathNodes ||
        heap.size >= maxQueue ||
        (!prev && bestByState.size >= maxStates)
      ) {
        return returnNonExhaustive();
      }

      const nextNodeId = pathNodes.length;
      pathNodes.push({ parent: cur.nodeId, offerId: co.offer.id });

      const candidate: StateMetric = { cost: nextCost, steps: nextSteps, extra: nextExtra, nodeId: nextNodeId };
      if (!prev || isBetterMetric(candidate, prev, pathNodes)) {
        bestByState.set(tr.nextMask, candidate);
        heap.push({
          f: nextF,
          cost: nextCost,
          steps: nextSteps,
          extra: nextExtra,
          mask: tr.nextMask,
          nodeId: nextNodeId,
        });
      }
    }
  }

  return returnNonExhaustive();
}

/** Convenience wrapper matching qa/check.mjs contract. */
export function solve(input: SolverInput): SolverResult | null {
  const result = solveDetailed(input);
  if (!result) return null;
  return { cost: result.cost, ids: result.ids };
}
