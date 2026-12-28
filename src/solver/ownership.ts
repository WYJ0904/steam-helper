import type { GameRecord } from '../types/catalog.js';

/** Follow only explicit, known memberships, once even for nested or cyclic passes. */
export function expandGrants(ids: Iterable<string>, includes: ReadonlyMap<string, string[]>): Set<string> {
  const expanded = new Set(ids);
  for (const id of expanded) {
    for (const child of includes.get(id) ?? []) {
      if (includes.has(child)) expanded.add(child);
    }
  }
  return expanded;
}

export interface EffectiveOwnership {
  /** Exact IDs actively selected by the user (or applied from an edition preset) */
  directIds: string[];
  /** Union of directIds and verified entitlements transitively included by passes/wrappers */
  effectiveIds: string[];
  /** Map from child entitlement ID -> parent ID(s) in directIds that cover it */
  derivedBy: Record<string, string[]>;
}

/**
 * Single shared source of truth for expanding owned entitlements (e.g., Season Pass -> included DLCs).
 * Preserves asymmetry:
 *  - Owning a pass covers its verified `includes`.
 *  - Owning all included DLCs does NOT mark the pass itself as owned.
 *  - Removing a pass removes only derived coverage; directly owned DLCs stay intact.
 */
export function resolveEffectiveOwned(
  game: GameRecord,
  directOwnedIds: string[],
): EffectiveOwnership {
  const entById = new Map(game.entitlements.map((e) => [e.id, e]));
  const directIds = [...new Set(directOwnedIds)];
  const effectiveSet = new Set<string>(directIds);
  const derivedBy: Record<string, string[]> = {};

  for (const parentId of directIds) {
    const queue = [parentId];
    const visited = new Set<string>([parentId]);
    while (queue.length > 0) {
      const curId = queue.shift()!;
      const ent = entById.get(curId);
      if (!ent?.includes?.length) continue;
      for (const childId of ent.includes) {
        if (!entById.has(childId)) continue;
        effectiveSet.add(childId);
        if (!derivedBy[childId]) derivedBy[childId] = [];
        if (!derivedBy[childId].includes(parentId)) {
          derivedBy[childId].push(parentId);
        }
        if (!visited.has(childId)) {
          visited.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  return {
    directIds,
    effectiveIds: [...effectiveSet],
    derivedBy,
  };
}

export function getShortParentLabel(game: GameRecord, parentId: string): string {
  const ent = game.entitlements.find((e) => e.id === parentId);
  if (!ent) return '套装';
  if (ent.category === 'season_pass') return '季票';
  return ent.nameZh.replace(/（.*）/, '');
}
