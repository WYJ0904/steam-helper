import assert from 'node:assert/strict';
import test from 'node:test';
import { solveDetailed } from '../dist-qa/solver/solve.js';

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickSubset(items, rng, minLen = 1, maxLen = items.length) {
  const out = [];
  for (const it of items) {
    if (rng() < 0.45) out.push(it);
  }
  if (out.length < minLen) {
    const idx = Math.floor(rng() * items.length);
    if (!out.includes(items[idx])) out.push(items[idx]);
  }
  if (out.length > maxLen) return out.slice(0, maxLen);
  return out;
}

function evalOracleTransition(offer, ownedMask, idxOf) {
  if (offer.reqMask && (offer.reqMask & ownedMask) !== offer.reqMask) return null;
  const added = offer.itemMask & ~ownedMask;
  if (added === 0) return null;
  if (offer.kind === 'together' && (offer.itemMask & ownedMask) !== 0) return null;
  let price;
  if (offer.kind === 'complete') {
    if (offer.completeItems) {
      let sum = 0;
      const unowned = ~ownedMask;
      for (const g of offer.completeItems) {
        if ((g.mask & unowned) !== 0) sum += g.price;
      }
      if (sum === 0 && (added & ~offer.freeMask) !== 0) return null;
      price = sum;
    } else {
      price = offer.quoteMap.get(added);
      if (price === undefined) return null;
    }
  } else {
    price = offer.price;
  }
  return { nextMask: ownedMask | added, price, added };
}

function oraclePop(m) {
  let c = 0;
  let x = m;
  while (x > 0) {
    x &= x - 1;
    c++;
  }
  return c;
}

function compareLex(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function exactDijkstraOracle(owned, target, offers, allItems) {
  const idxOf = new Map(allItems.map((id, i) => [id, i]));
  let initMask = 0;
  for (const id of owned) initMask |= 1 << idxOf.get(id);
  let targetMask = 0;
  for (const id of target) targetMask |= 1 << idxOf.get(id);
  if ((initMask & targetMask) === targetMask) {
    return { cost: 0, steps: 0, extra: 0, ids: [] };
  }
  const neededUniverse = initMask | targetMask;

  const compiled = offers.map((o) => {
    let itemMask = 0;
    for (const id of o.items) itemMask |= 1 << idxOf.get(id);
    let reqMask = 0;
    for (const id of o.requires ?? []) reqMask |= 1 << idxOf.get(id);
    let freeMask = 0;
    for (const id of o.freeItems ?? []) freeMask |= 1 << idxOf.get(id);
    const quoteMap = new Map();
    if (o.quotes) {
      for (const q of o.quotes) {
        let qm = 0;
        for (const id of q.missing) qm |= 1 << idxOf.get(id);
        quoteMap.set(qm, q.price);
      }
    }
    const completeItems = o.completeItems
      ? o.completeItems.map((g) => {
          let gm = 0;
          for (const id of g.items) gm |= 1 << idxOf.get(id);
          return { mask: gm, price: g.price };
        })
      : null;
    return { id: o.id, kind: o.kind, price: o.price, itemMask, reqMask, freeMask, quoteMap, completeItems };
  });

  // Min-heap Dijkstra on (cost, steps, extra, lexIds)
  const better = (a, b) => {
    if (a.cost !== b.cost) return a.cost < b.cost;
    if (a.steps !== b.steps) return a.steps < b.steps;
    if (a.extra !== b.extra) return a.extra < b.extra;
    return compareLex(a.ids, b.ids) < 0;
  };
  const heap = [];
  const push = (node) => {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!better(heap[i], heap[p])) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < heap.length && better(heap[l], heap[s])) s = l;
        if (r < heap.length && better(heap[r], heap[s])) s = r;
        if (s === i) break;
        [heap[i], heap[s]] = [heap[s], heap[i]];
        i = s;
      }
    }
    return top;
  };

  const best = new Map();
  const start = { cost: 0, steps: 0, extra: 0, mask: initMask, ids: [] };
  best.set(initMask, start);
  push(start);

  while (heap.length > 0) {
    const cur = pop();
    const rec = best.get(cur.mask);
    if (rec && better(rec, cur)) continue;
    if ((cur.mask & targetMask) === targetMask) {
      return { cost: cur.cost, steps: cur.steps, extra: cur.extra, ids: cur.ids };
    }
    for (const o of compiled) {
      const tr = evalOracleTransition(o, cur.mask, idxOf);
      if (!tr) continue;
      const next = {
        cost: cur.cost + tr.price,
        steps: cur.steps + 1,
        extra: cur.extra + oraclePop(tr.added & ~neededUniverse),
        mask: tr.nextMask,
        ids: [...cur.ids, o.id],
      };
      const prev = best.get(tr.nextMask);
      if (!prev || better(next, prev)) {
        best.set(tr.nextMask, next);
        push(next);
      }
    }
  }
  return null;
}

test('Independent exact Dijkstra oracle matches solveDetailed across 10,000 randomized offer graphs', () => {
  const rng = makeRng(20261227);
  const TRIALS = 10000;
  let reachable = 0;
  let unreachable = 0;

  for (let t = 0; t < TRIALS; t++) {
    const nItems = 3 + Math.floor(rng() * 4); // 3..6 items for exact Dijkstra speed
    const items = Array.from({ length: nItems }, (_, i) => `I${i}`);
    const owned = rng() < 0.55 ? pickSubset(items, rng, 0, Math.max(0, nItems - 1)) : [];
    const target = pickSubset(items, rng, 1, nItems);
    const nOffers = 2 + Math.floor(rng() * 7); // 2..8 offers
    const offers = [];
    const prefixes = ['oa', 'ob', 'oc', 'od', 'oe', 'of', 'og', 'oh'];

    for (let j = 0; j < nOffers; j++) {
      const id = `${prefixes[j % prefixes.length]}_${j}`;
      const oItems = pickSubset(items, rng, 1, Math.min(4, nItems));
      const kindRoll = rng();
      const kind = kindRoll < 0.45 ? 'fixed' : kindRoll < 0.68 ? 'together' : 'complete';
      const unownedCandidates = items.filter((x) => !oItems.includes(x));
      const requires =
        unownedCandidates.length > 0 && rng() < 0.35
          ? [unownedCandidates[Math.floor(rng() * unownedCandidates.length)]]
          : [];

      if (kind === 'complete') {
        const useDynamic = rng() < 0.6;
        if (useDynamic) {
          const freeItems = rng() < 0.25 ? [oItems[0]] : [];
          const completeItems = oItems.map((it) => ({
            items: [it],
            price: freeItems.includes(it) ? 0 : (rng() < 0.12 ? 0 : (1 + Math.floor(rng() * 5)) * 10),
          }));
          offers.push({ id, items: oItems, kind: 'complete', price: null, completeItems, freeItems, requires, region: 'CN', currency: 'CNY' });
        } else {
          // Static quotes subset
          const quotes = [];
          const total = 1 << oItems.length;
          for (let m = 1; m < total; m++) {
            if (rng() < 0.2 && m !== total - 1) continue;
            const miss = [];
            for (let b = 0; b < oItems.length; b++) {
              if ((m & (1 << b)) !== 0) miss.push(oItems[b]);
            }
            quotes.push({ missing: miss, price: (1 + Math.floor(rng() * 6)) * 10 });
          }
          offers.push({ id, items: oItems, kind: 'complete', price: null, quotes, requires, region: 'CN', currency: 'CNY' });
        }
      } else {
        const price = rng() < 0.08 ? 0 : (1 + Math.floor(rng() * 6)) * 10;
        offers.push({ id, items: oItems, kind, price, requires, region: 'CN', currency: 'CNY' });
      }
    }

    const expected = exactDijkstraOracle(owned, target, offers, items);
    const actual = solveDetailed({ owned, target, region: 'CN', currency: 'CNY', offers });

    if (expected === null) {
      unreachable++;
      assert.equal(actual, null, `Trial #${t}: expected null, got ${JSON.stringify(actual)}`);
    } else {
      reachable++;
      assert.ok(actual, `Trial #${t}: expected ${JSON.stringify(expected)}, got null`);
      assert.equal(actual.exhaustive, true, `Trial #${t}: must be exhaustive`);
      assert.equal(actual.cost, expected.cost, `Trial #${t}: cost mismatch (expected ${expected.cost}, got ${actual.cost})`);
      assert.equal(actual.ids.length, expected.steps, `Trial #${t}: steps mismatch`);
      assert.equal(actual.extraItems.length, expected.extra, `Trial #${t}: extra mismatch`);
      assert.deepEqual(actual.ids, expected.ids, `Trial #${t}: lex mismatch (expected ${expected.ids.join('|')}, got ${actual.ids.join('|')})`);
    }
  }

  assert.ok(reachable > 1000 && unreachable > 100, `sanity: reachable=${reachable}, unreachable=${unreachable}`);
});

test('Large complex CTS bundles (15, 25, 56, 75 items): exact optimum or honest capped fallback', () => {
  // 1) 15-item CTS + 13 cheaper standalones -> exact 8500
  const items15 = Array.from({ length: 15 }, (_, i) => `A${i}`);
  const r15 = solveDetailed({
    owned: [],
    target: items15,
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'bundle/15',
        items: items15,
        kind: 'complete',
        price: null,
        completeItems: items15.map((x) => ({ items: [x], price: 1000 })),
        region: 'CN',
        currency: 'CNY',
      },
      ...items15.slice(0, 13).map((x, i) => ({
        id: `sub/15_${i}`,
        items: [x],
        kind: 'fixed',
        price: 500,
        region: 'CN',
        currency: 'CNY',
      })),
    ],
    maxNodes: 200000,
  });
  assert.ok(r15);
  assert.equal(r15.cost, 8500);
  assert.equal(r15.exhaustive, true);

  // 2) 25-item BL3-like CTS: base + season pass (covers 4 story) + 20 cosmetics
  const items25 = ['base', ...Array.from({ length: 4 }, (_, i) => `story${i}`), ...Array.from({ length: 20 }, (_, i) => `cos${i}`)];
  const r25 = solveDetailed({
    owned: [],
    target: items25,
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'bundle/bl3_25',
        items: items25,
        kind: 'complete',
        price: null,
        completeItems: [
          { items: ['base'], price: 4000 },
          ...Array.from({ length: 4 }, (_, i) => ({ items: [`story${i}`], price: 1200 })),
          ...Array.from({ length: 20 }, (_, i) => ({ items: [`cos${i}`], price: 200 })),
        ],
        region: 'CN',
        currency: 'CNY',
      },
      { id: 'sub/bl3_base', items: ['base'], kind: 'fixed', price: 3900, region: 'CN', currency: 'CNY' },
      { id: 'sub/bl3_sp', items: ['story0', 'story1', 'story2', 'story3'], kind: 'fixed', requires: ['base'], price: 3000, region: 'CN', currency: 'CNY' },
    ],
    maxNodes: 100000,
  });
  assert.ok(r25);
  // Optimal: base(3900) + sp(3000) + bundle for 20 cos(4000) = 10900 (vs 12800 bundle alone)
  assert.equal(r25.cost, 10900);
  assert.equal(r25.exhaustive, true);

  // 3) 56-item Pandora-like CTS with 6 competing cross-game sub-offers
  const items56 = Array.from({ length: 56 }, (_, i) => `P${i}`);
  const r56 = solveDetailed({
    owned: items56.slice(0, 10),
    target: items56,
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'bundle/pandora56',
        items: items56,
        kind: 'complete',
        price: null,
        completeItems: items56.map((x) => ({ items: [x], price: 500 })),
        region: 'CN',
        currency: 'CNY',
      },
      ...Array.from({ length: 6 }, (_, g) => ({
        id: `sub/pack_${g}`,
        items: items56.slice(10 + g * 6, 16 + g * 6),
        kind: 'fixed',
        price: g % 2 === 0 ? 1800 : 3500,
        region: 'CN',
        currency: 'CNY',
      })),
    ],
    maxNodes: 100000,
  });
  assert.ok(r56);
  // 46 missing * 500 = 23000; 3 cheaper packs (g=0,2,4) replace 18 items for 3*1800=5400 instead of 9000 -> saves 3600 -> 19400!
  assert.equal(r56.cost, 19400);
  assert.equal(r56.exhaustive, true);

  // 4) 75-item Cities: Skylines-like CTS with budget-capped maxNodes -> graceful exhaustive=false
  const items75 = Array.from({ length: 75 }, (_, i) => `C${i}`);
  const r75 = solveDetailed({
    owned: [],
    target: items75,
    region: 'CN',
    currency: 'CNY',
    offers: [
      {
        id: 'bundle/cs75',
        items: items75,
        kind: 'complete',
        price: null,
        completeItems: items75.map((x) => ({ items: [x], price: 600 })),
        region: 'CN',
        currency: 'CNY',
      },
      ...items75.slice(0, 30).map((x, i) => ({
        id: `sub/cs_${i}`,
        items: [x],
        kind: 'fixed',
        price: 550,
        region: 'CN',
        currency: 'CNY',
      })),
    ],
    maxNodes: 20,
  });
  assert.ok(r75);
  assert.equal(r75.exhaustive, false, 'budget-capped 75-item graph must honestly report exhaustive=false');
  assert.ok(r75.cost <= 75 * 600, 'fallback plan must still be valid and <= naive bundle cost');
});
