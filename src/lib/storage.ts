import type { SavedGameSelection, ManualQuotesMap, StoreRegion } from '../types/catalog.js';
import type { ImportedLibraryState } from './steamInventory.js';
import { isSupportedRegion } from './regions.js';

const STORAGE_KEY = 'thewyj_steam_state_v1';

export type {SavedGameSelection} from '../types/catalog.js';

export interface RecentGameItem {
  appId: number;
  title: string;
  visitedAt: string;
}

export interface LocalUserState {
  region: StoreRegion;
  favorites: number[];
  launchers?:Record<number,number>;
  recent: number[];
  recentItems: RecentGameItem[];
  games: Record<string, SavedGameSelection>;
  manualQuotes: ManualQuotesMap;
  importedLibrary: ImportedLibraryState | null;
}

export function defaultUserState(): LocalUserState {
  return {
    region: 'CN',
    favorites: [],
    recent: [],
    recentItems: [],
    games: {},
    manualQuotes: {},
    importedLibrary: null,
  };
}

function canUseStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadUserState(): LocalUserState {
  if (!canUseStorage()) return defaultUserState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultUserState();
    const parsed = JSON.parse(raw) as Partial<LocalUserState>;
    const recentItems = Array.isArray(parsed.recentItems)
      ? parsed.recentItems.filter(
          (it): it is RecentGameItem =>
            Boolean(it) &&
            Number.isInteger(it.appId) &&
            it.appId > 0 &&
            typeof it.title === 'string' &&
            it.title.trim().length > 0,
        )
      : [];
    const rawLib = parsed.importedLibrary;
    let importedLibrary: ImportedLibraryState | null = null;
    if (rawLib && typeof rawLib === 'object' && Array.isArray(rawLib.games)) {
      const cleanGames = rawLib.games
        .filter(
          (g): g is { appId: number; name?: string; playtimeMinutes?: number } =>
            Boolean(g) && Number.isInteger(g.appId) && g.appId > 0 && g.appId <= 4294967295,
        )
        .slice(0, 5000);
      const cleanDlcStatus: ImportedLibraryState['dlcStatus'] = {};
      if (rawLib.dlcStatus && typeof rawLib.dlcStatus === 'object') {
        for (const [k, v] of Object.entries(rawLib.dlcStatus)) {
          if (v === 'owned' || v === 'unowned' || v === 'unknown') cleanDlcStatus[k] = v;
        }
      }
      importedLibrary = {
        source: rawLib.source === 'steam_api' ? 'steam_api' : 'batch',
        steamId64: typeof rawLib.steamId64 === 'string' ? rawLib.steamId64 : undefined,
        vanity: typeof rawLib.vanity === 'string' ? rawLib.vanity : undefined,
        importedAt: typeof rawLib.importedAt === 'string' ? rawLib.importedAt : '',
        games: cleanGames,
        dlcStatus: cleanDlcStatus,
      };
    }

    return {
      region: isSupportedRegion(parsed.region) ? parsed.region : 'CN',
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites.filter((n) => Number.isInteger(n)) : [],
      recent: Array.isArray(parsed.recent) ? parsed.recent.filter((n) => Number.isInteger(n)) : [],
      recentItems,
      launchers: Object.fromEntries(Object.entries(parsed.launchers??{}).filter(([k,v])=>/^[1-9]\d{0,9}$/.test(k)&&Number.isInteger(v)&&v>0&&v<=4294967295&&v!==Number(k))),
      games: parsed.games && typeof parsed.games === 'object' ? parsed.games : {},
      manualQuotes: parsed.manualQuotes && typeof parsed.manualQuotes === 'object' ? parsed.manualQuotes : {},
      importedLibrary,
    };
  } catch {
    return defaultUserState();
  }
}

export function saveUserState(state: LocalUserState): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota or privacy mode errors gracefully
  }
}

export function clearAllUserState(): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
