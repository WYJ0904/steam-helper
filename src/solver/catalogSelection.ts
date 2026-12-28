import type { GameRecord, Offer, SavedGameSelection } from '../types/catalog.js';

/** Keep a snapshot of selected rights. Editing a preset should not silently
 * reapply tomorrow's contents or remove DLC the shopper had checked separately. */
export function selectProduct(
  game: GameRecord,
  selection: SavedGameSelection,
  product: Offer | null,
): SavedGameSelection {
  const next = { ...selection, updatedAt: new Date().toISOString() };
  if (!product) return { ...next, ownedIds: [], presetEditionId: undefined, packSelections: undefined };
  const containsBase = product.grants.some((x) => x.entitlementId === game.baseEntitlementId);
  const previous = selection.packSelections ?? {};
  const packs = { ...previous };
  const covered = new Set(Object.values(previous).flat());
  const manual = selection.ownedIds.filter((id) => !covered.has(id));
  if (containsBase && selection.presetEditionId) delete packs[selection.presetEditionId];
  const remove = !containsBase && !!previous[product.id];
  if (remove) delete packs[product.id];
  else {
    const supplied = product.grants.map((x) => x.entitlementId);
    // A verified pass owns its listed children transitively. Store only the
    // pass ID when it grants exactly those rights, so unchecking it works.
    const pass = game.entitlements.find(
      (e) =>
        e.category === 'season_pass' &&
        supplied.includes(e.id) &&
        e.includes?.length === supplied.length - 1 &&
        e.includes.every((id) => supplied.includes(id)),
    );
    packs[product.id] = (pass ? [pass.id] : supplied).filter((id) => !manual.includes(id));
  }
  return {
    ...next,
    presetEditionId: containsBase ? product.id : selection.presetEditionId,
    packSelections: packs,
    ownedIds: [...new Set([...manual, ...Object.values(packs).flat()])],
  };
}

export function changeOwned(selection: SavedGameSelection, id: string): SavedGameSelection {
  const owned = new Set(selection.ownedIds);
  const packs = { ...selection.packSelections };
  let presetEditionId = selection.presetEditionId;
  if (owned.has(id)) {
    owned.delete(id);
    for (const [key, ids] of Object.entries(packs)) {
      if (!ids.includes(id)) continue;
      delete packs[key];
      if (presetEditionId === key) presetEditionId = undefined;
    }
  } else owned.add(id);
  return {
    ...selection,
    ownedIds: [...owned],
    packSelections: packs,
    presetEditionId,
    updatedAt: new Date().toISOString(),
  };
}

// Recreate the projection on each visit. Never copy inferred ownership into
// another title's stored selection, otherwise undoing the source would not work.
export function sharedLicenses(game: GameRecord, saved: Record<string, SavedGameSelection>) {
  const result = new Map<string, number>();
  const host = game.storeScope?.launcherId;
  if (!host) return result;
  for (const e of game.entitlements) {
    if (
      !e.appId ||
      e.appId === game.appId ||
      e.category === 'base' ||
      e.isCrossGame ||
      e.isUnlisted ||
      !e.compatibleTitles?.includes(game.appId) ||
      ['timed', 'upcoming', 'unavailable'].includes(e.availability ?? '')
    )
      continue;
    if (saved[game.appId]?.ownedIds?.includes(e.id)) continue;
    const source = e.compatibleTitles.find(
      (id) => id !== host && id !== game.appId && saved[id]?.ownedIds?.includes(e.id),
    );
    if (source) result.set(e.id, source);
  }
  return result;
}

// Use the stored license snapshot, never the translated name or a different
// market's price, when a publisher gives the same edition another package ID.
export function selectedEdition(editions: Offer[], selection: SavedGameSelection, effective: string[]) {
  const covers = (offer: Offer) => offer.grants.every((g) => effective.includes(g.entitlementId));
  const current = editions.find((o) => o.id === selection.presetEditionId && covers(o));
  if (current) return current;
  const previous = selection.presetEditionId && selection.packSelections?.[selection.presetEditionId];
  if (Array.isArray(previous) && previous.length > 1) {
    const equivalent = editions.find(
      (o) =>
        covers(o) &&
        o.grants.length === previous.length &&
        o.grants.every((g) => previous.includes(g.entitlementId)),
    );
    if (equivalent) return equivalent;
  }
  return editions.find((o) => o.editionTier === 'base' && covers(o));
}
