import type { GameRecord } from '../types/catalog.js';
import {
  hasNumericTokenBoundary,
  normalizeCompactKey,
  normalizeSearchKey,
} from './steamIndex.js';
import { parseSteamInput } from './steamUrl.js';

export interface SearchMatch {
  game: GameRecord;
  score: number;
  reason: string;
}

function includesWithPriority(
  norm: string,
  compact: string,
  qNorm: string,
  qCompact: string,
): { matched: boolean; boundaryOk: boolean } {
  const normHit = norm.includes(qNorm);
  const compactHit = compact.includes(qCompact);
  if (!normHit && !compactHit) return { matched: false, boundaryOk: false };
  const boundaryOk =
    (normHit && hasNumericTokenBoundary(norm, qNorm)) ||
    (compactHit && hasNumericTokenBoundary(compact, qCompact));
  return { matched: true, boundaryOk };
}

function startsWithWithPriority(
  norm: string,
  compact: string,
  qNorm: string,
  qCompact: string,
): { matched: boolean; boundaryOk: boolean } {
  const normHit = norm.startsWith(qNorm);
  const compactHit = compact.startsWith(qCompact);
  if (!normHit && !compactHit) return { matched: false, boundaryOk: false };
  const boundaryOk =
    (normHit && hasNumericTokenBoundary(norm, qNorm)) ||
    (compactHit && hasNumericTokenBoundary(compact, qCompact));
  return { matched: true, boundaryOk };
}

/**
 * Strips Unicode trademark/symbol codepoints BEFORE NFKC inside curated matching
 * so ™ does not expand into ASCII "tm", without altering D1's normalizeSearchKey contract.
 */
function normalizeMatchText(text: string): string {
  return normalizeSearchKey(text.replace(/[™®©℠]/gu, ''));
}

/**
 * Shared generic matching & scoring for curated games (used by both SearchBar and Worker).
 * Handles NFKC fullwidth/halfwidth, case, punctuation/spacing variants, existing aliases,
 * numeric sequel boundaries, and pure-symbol queries without per-game hardcoding.
 */
export function matchCuratedGame(game: GameRecord, rawText: string): { score: number; reason: string } | null {
  if (!rawText.trim()) return { score: 10, reason: '已收录' };

  const qCompact = normalizeCompactKey(rawText);
  // Pure punctuation/symbol queries (e.g. "---", "???", "™") must NOT match every game
  if (!qCompact) return null;

  const qNorm = normalizeMatchText(rawText);

  const idStr = String(game.appId);
  if (idStr === qNorm) {
    return { score: 950, reason: `AppID ${game.appId}` };
  }

  const zhNorm = normalizeMatchText(game.nameZh);
  const enNorm = normalizeMatchText(game.nameEn);
  const zhCompact = normalizeCompactKey(game.nameZh);
  const enCompact = normalizeCompactKey(game.nameEn);

  if (zhNorm === qNorm || enNorm === qNorm || zhCompact === qCompact || enCompact === qCompact) {
    return { score: 900, reason: '精确匹配' };
  }

  const aliases = game.aliases.map((a) => ({
    norm: normalizeMatchText(a),
    compact: normalizeCompactKey(a),
  }));

  if (aliases.some((a) => a.norm === qNorm || (a.compact && a.compact === qCompact))) {
    return { score: 850, reason: '常用别名匹配' };
  }

  const prefixZh = startsWithWithPriority(zhNorm, zhCompact, qNorm, qCompact);
  const prefixEn = startsWithWithPriority(enNorm, enCompact, qNorm, qCompact);
  if (prefixZh.matched || prefixEn.matched) {
    const boundaryOk = prefixZh.boundaryOk || prefixEn.boundaryOk;
    return { score: boundaryOk ? 720 : 640, reason: '名称匹配' };
  }

  const subZh = includesWithPriority(zhNorm, zhCompact, qNorm, qCompact);
  const subEn = includesWithPriority(enNorm, enCompact, qNorm, qCompact);
  if (subZh.matched || subEn.matched) {
    const boundaryOk = subZh.boundaryOk || subEn.boundaryOk;
    return { score: boundaryOk ? 580 : 500, reason: '名称包含' };
  }

  let aliasMatched = false;
  let aliasBoundaryOk = false;
  for (const a of aliases) {
    const hit = includesWithPriority(a.norm, a.compact, qNorm, qCompact);
    if (hit.matched) {
      aliasMatched = true;
      if (hit.boundaryOk) {
        aliasBoundaryOk = true;
        break;
      }
    }
  }
  if (aliasMatched) {
    return { score: aliasBoundaryOk ? 470 : 410, reason: '别名匹配' };
  }

  const bases = [zhCompact,zhCompact.replace(/重制版$/, ''),enCompact,...aliases.map(a=>a.compact)];
  let bestDlc: { nameZh: string; score: number } | null = null;
  for (const e of game.entitlements) {
    if (e.isCrossGame) continue;
    for (const base of bases) {
      const rest = base && qCompact.startsWith(base) ? qCompact.slice(base.length) : '';
      if (rest.length >= 2 && [e.nameZh,e.nameEn].some(title=>normalizeCompactKey(title).includes(rest))) {
        return {score:810,reason:'包含「'+e.nameZh+'」'};
      }
    }
    if (String(e.appId ?? '') === qNorm) {
      bestDlc = { nameZh: e.nameZh, score: 380 };
      break;
    }
    const eZh = includesWithPriority(
      normalizeMatchText(e.nameZh),
      normalizeCompactKey(e.nameZh),
      qNorm,
      qCompact,
    );
    const eEn = includesWithPriority(
      normalizeMatchText(e.nameEn),
      normalizeCompactKey(e.nameEn),
      qNorm,
      qCompact,
    );
    if (eZh.matched || eEn.matched) {
      const s = eZh.boundaryOk || eEn.boundaryOk ? 350 : 310;
      if (!bestDlc || s > bestDlc.score) {
        bestDlc = { nameZh: e.nameZh, score: s };
      }
    }
  }
  if (bestDlc) {
    return { score: bestDlc.score, reason: `包含「${bestDlc.nameZh}」` };
  }

  return null;
}

export function searchGames(games: GameRecord[], rawQuery: string): SearchMatch[] {
  const parsed = parseSteamInput(rawQuery);
  if (parsed.kind === 'invalid_url') {
    return [];
  }

  const matchesById = new Map<number, SearchMatch>();
  const addOrUpgrade = (game: GameRecord, score: number, reason: string) => {
    const prev = matchesById.get(game.appId);
    if (!prev || score > prev.score) {
      matchesById.set(game.appId, { game, score, reason });
    }
  };

  if (parsed.kind === 'appId') {
    // Prefer direct base-game AppID over a game that only references it as an entitlement/DLC
    const directBase = games.find((g) => g.appId === parsed.appId);
    if (directBase) {
      addOrUpgrade(directBase, 1000, `AppID ${parsed.appId}`);
    } else {
      for (const g of games) {
        if (g.entitlements.some((e) => !e.isCrossGame && e.appId === parsed.appId)) {
          addOrUpgrade(g, 980, `包含 DLC AppID ${parsed.appId}`);
        }
      }
    }

    // Ambiguous pure numeric input (e.g. "2077", "4"): also match titles & aliases at lower score
    const normalizedDigits = rawQuery.normalize('NFKC').trim();
    if (/^\d+$/.test(normalizedDigits)) {
      for (const game of games) {
        const hit = matchCuratedGame(game, normalizedDigits);
        if (hit) {
          addOrUpgrade(game, Math.min(hit.score, 900), hit.reason);
        }
      }
    }

    return [...matchesById.values()].sort((a, b) => b.score - a.score || a.game.appId - b.game.appId);
  }

  if (!parsed.text.trim()) {
    return games.map((game) => ({ game, score: 10, reason: '已收录' }));
  }

  for (const game of games) {
    const hit = matchCuratedGame(game, parsed.text);
    if (hit) {
      matchesById.set(game.appId, { game, score: hit.score, reason: hit.reason });
    }
  }

  return [...matchesById.values()].sort((a, b) => b.score - a.score || a.game.appId - b.game.appId);
}
