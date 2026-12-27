import type { GoalId, StoreRegion } from '../types/catalog.js';
import { isSupportedRegion } from './regions.js';

export interface SharePayload {
  region: StoreRegion;
  goal: GoalId;
  /** Owned items are NEVER exported by default unless user explicitly opts in */
  owned?: string[];
  target?: string[];
}

const VALID_GOALS = new Set<GoalId>(['story', 'playable', 'all_dlc', 'custom']);

/**
 * Builds a shareable URL for a game page.
 * Privacy default: ONLY game, region, and goal are included unless includeOwned === true.
 */
export function buildShareUrl(
  origin: string,
  appId: number,
  region: StoreRegion,
  goal: GoalId,
  options?: { includeOwned?: boolean; ownedIds?: string[]; customTargetIds?: string[] },
): string {
  const url = new URL(`/game/${appId}/`, origin);
  url.searchParams.set('region', region);
  url.searchParams.set('goal', goal);

  if (goal === 'custom' && options?.customTargetIds?.length) {
    url.searchParams.set('target', options.customTargetIds.slice(0, 40).join(','));
  }

  if (options?.includeOwned && options.ownedIds && options.ownedIds.length > 0) {
    url.searchParams.set('owned', options.ownedIds.slice(0, 40).join(','));
  }
  return url.toString();
}

export function parseShareParams(search: string): Partial<SharePayload> {
  const params = new URLSearchParams(search);
  const out: Partial<SharePayload> = {};

  const regionRaw = params.get('region')?.toUpperCase();
  if (isSupportedRegion(regionRaw)) {
    out.region = regionRaw;
  }

  const goalRaw = params.get('goal') as GoalId | undefined;
  if (goalRaw && VALID_GOALS.has(goalRaw)) {
    out.goal = goalRaw;
  }

  const ownedRaw = params.get('owned');
  if (ownedRaw) {
    out.owned = ownedRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[a-z_]+\/[0-9a-z_-]+$/i.test(s))
      .slice(0, 40);
  }

  const targetRaw = params.get('target');
  if (targetRaw) {
    out.target = targetRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[a-z_]+\/[0-9a-z_-]+$/i.test(s))
      .slice(0, 40);
  }

  return out;
}
