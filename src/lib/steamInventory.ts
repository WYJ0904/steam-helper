// Pure, SSRF-safe Steam inventory & batch import parser.
// Strict privacy boundary: NEVER accepts passwords, cookies, session tokens, or API keys from users.
import type { GameRecord } from '../types/catalog.js';

export type DlcOwnershipStatus = 'owned' | 'unowned' | 'unknown';

export interface ImportedGameEntry {
  appId: number;
  name?: string;
  playtimeMinutes?: number;
}

export interface ImportedLibraryState {
  source: 'steam_api' | 'batch';
  steamId64?: string;
  vanity?: string;
  importedAt: string;
  games: ImportedGameEntry[];
  /** Keyed by `${gameAppId}:${entitlementId}`, e.g. "2050650:app/2109300" */
  dlcStatus: Record<string, DlcOwnershipStatus>;
}

export type ParsedSteamProfileInput =
  | { kind: 'steamid64'; steamId64: string; canonicalUrl: string }
  | { kind: 'vanity'; vanity: string; canonicalUrl: string }
  | { kind: 'invalid'; reason: string };

const MIN_INDIVIDUAL_STEAMID64 = 76561197960265728n;
const MAX_INDIVIDUAL_STEAMID64 = 76561202255233023n; // + 4294967295n (32-bit account ID)
const MAX_IMPORT_GAMES = 5000;

export function isValidAppId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;
}

export function isValidSteamId64(raw: string): boolean {
  if (!/^\d{17}$/.test(raw)) return false;
  try {
    const val = BigInt(raw);
    return val >= MIN_INDIVIDUAL_STEAMID64 && val <= MAX_INDIVIDUAL_STEAMID64;
  } catch {
    return false;
  }
}

function looksLikeSecretOrCredential(raw: string): boolean {
  // Narrow strictly to explicit key=value / cookie / header / JWT token structures
  // so legitimate Steam game titles like "The Password Game" (AppID 2512030) import cleanly!
  return /(steamloginsecure\s*=|sessionid\s*=\s*[a-f0-9]{12,}|(?:^|[\s;,{"'])(?:password|passwd)\s*[=:]\s*["']?[^\s,"'}]+|cookie\s*:\s*[^\n]+|authorization\s*:\s*bearer\s+|bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|api[_-]?key\s*[=:]\s*["']?[A-Za-z0-9_-]{8,})/i.test(raw);
}

/**
 * Strictly parses SteamID64 or steamcommunity.com profile URLs.
 * Blocks SSRF, arbitrary hosts, userinfo, custom ports, and accidentally pasted secrets/cookies.
 */
export function parseSteamProfileInput(raw: unknown): ParsedSteamProfileInput {
  if (typeof raw !== 'string') {
    return { kind: 'invalid', reason: '请输入 SteamID64 或 Steam 个人资料链接。' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return { kind: 'invalid', reason: '输入为空或包含非法字符。' };
  }
  if (looksLikeSecretOrCredential(trimmed)) {
    return {
      kind: 'invalid',
      reason: '出于安全考虑，请勿粘贴密码、Cookie、令牌或 API Key；只需 SteamID64 或公开个人资料链接。',
    };
  }

  // Pure numeric SteamID64 (allow fullwidth digits from Chinese IME safely)
  if (/^[0-9０-９]+$/u.test(trimmed)) {
    const digits = trimmed.normalize('NFKC');
    if (isValidSteamId64(digits)) {
      return {
        kind: 'steamid64',
        steamId64: digits,
        canonicalUrl: `https://steamcommunity.com/profiles/${digits}/`,
      };
    }
    return {
      kind: 'invalid',
      reason: 'SteamID64 应为 17 位个人账号数字 ID（例如 76561198000000000）。',
    };
  }

  const normalizedUrl = /^(?:www\.)?steamcommunity\.com\//i.test(trimmed)
    ? `https://${trimmed}`
    : trimmed;

  if (/^(?:https?:|\/\/)|:\/\//i.test(normalizedUrl)) {
    if (!/^https?:\/\/(?:www\.)?steamcommunity\.com\//i.test(normalizedUrl) || normalizedUrl.includes('\\')) {
      return {
        kind: 'invalid',
        reason: '仅支持 steamcommunity.com 的个人资料链接（/profiles/数字 或 /id/自定义ID）。',
      };
    }
    let url: URL;
    try {
      url = new URL(normalizedUrl);
    } catch {
      return { kind: 'invalid', reason: '个人资料链接格式无效。' };
    }
    const host = url.hostname.toLowerCase();
    if (
      (host !== 'steamcommunity.com' && host !== 'www.steamcommunity.com') ||
      url.username ||
      url.password ||
      url.port
    ) {
      return {
        kind: 'invalid',
        reason: '仅解析标准 steamcommunity.com 公开个人资料链接。',
      };
    }
    const profileMatch = url.pathname.match(/^\/profiles\/(\d{17})(?:\/|$)/);
    if (profileMatch) {
      const id = profileMatch[1];
      if (!isValidSteamId64(id)) {
        return { kind: 'invalid', reason: '链接中的 SteamID64 超出有效个人账号范围。' };
      }
      return {
        kind: 'steamid64',
        steamId64: id,
        canonicalUrl: `https://steamcommunity.com/profiles/${id}/`,
      };
    }
    const vanityMatch = url.pathname.match(/^\/id\/([A-Za-z0-9_-]{2,64})(?:\/|$)/);
    if (vanityMatch) {
      const vanity = vanityMatch[1];
      return {
        kind: 'vanity',
        vanity,
        canonicalUrl: `https://steamcommunity.com/id/${vanity}/`,
      };
    }
    return {
      kind: 'invalid',
      reason: '未在链接中识别出 /profiles/17位数字 或 /id/自定义ID。',
    };
  }

  return {
    kind: 'invalid',
    reason: '请输入 17 位 SteamID64，或完整的 steamcommunity.com 个人资料链接。',
  };
}

export interface ParsedBatchImport {
  games: ImportedGameEntry[];
  rejectedCount: number;
  truncated: boolean;
  error?: string;
}

/**
 * Parses batch-imported owned game lists locally in the browser:
 * - Steam GetOwnedGames JSON (`{ response: { games: [{ appid, name?, playtime_forever? }] } }`)
 * - Plain JSON array (`[2050650, 1196590]` or `[{ appid: 2050650, name: "..." }]`)
 * - CSV / whitespace / newline / comma separated AppIDs (with optional title column)
 */
export function parseBatchOwnedInput(raw: string): ParsedBatchImport {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { games: [], rejectedCount: 0, truncated: false, error: '请输入要导入的 AppID 列表或导出的 JSON。' };
  }
  if (looksLikeSecretOrCredential(trimmed)) {
    return {
      games: [],
      rejectedCount: 0,
      truncated: false,
      error: '检测到疑似密码、Cookie 或密钥内容，已拒绝导入。仅粘贴 AppID 或 GetOwnedGames 游戏列表即可。',
    };
  }

  const byId = new Map<number, ImportedGameEntry>();
  let rejectedCount = 0;

  const addEntry = (idVal: unknown, name?: unknown, playtime?: unknown) => {
    const num =
      typeof idVal === 'number'
        ? idVal
        : typeof idVal === 'string' && /^[1-9]\d{0,9}$/.test(idVal.trim())
          ? Number(idVal.trim())
          : NaN;
    if (!isValidAppId(num)) {
      rejectedCount++;
      return;
    }
    if (byId.has(num)) return;
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 180) : undefined;
    const cleanPlaytime =
      typeof playtime === 'number' && Number.isSafeInteger(playtime) && playtime >= 0
        ? playtime
        : undefined;
    byId.set(num, { appId: num, name: cleanName, playtimeMinutes: cleanPlaytime });
  };

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { games: [], rejectedCount: 1, truncated: false, error: 'JSON 格式无效，请检查括号或改用逗号/换行分隔 AppID。' };
    }
    const list: unknown[] | null = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? Array.isArray((parsed as { response?: { games?: unknown } }).response?.games)
          ? (parsed as { response: { games: unknown[] } }).response.games
          : Array.isArray((parsed as { games?: unknown }).games)
            ? (parsed as { games: unknown[] }).games
            : null
        : null;
    if (!list) {
      return {
        games: [],
        rejectedCount: 1,
        truncated: false,
        error: '未能识别 JSON 中的游戏数组（支持 [appid,...] 或 GetOwnedGames 的 response.games）。',
      };
    }
    for (const item of list) {
      if (typeof item === 'number' || typeof item === 'string') {
        addEntry(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        addEntry(rec.appid ?? rec.appId ?? rec.id, rec.name, rec.playtime_forever ?? rec.playtimeMinutes);
      } else {
        rejectedCount++;
      }
    }
  } else {
    // Line/CSV/comma/space separated text
    const lines = trimmed.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // Skip common CSV header line
      if (/^(?:appid|app_id|id)\s*(?:,|;|\t|$)/i.test(line)) continue;
      // If line looks like CSV row "2050650,Resident Evil 4"
      const csvMatch = line.match(/^([1-9]\d{0,9})\s*[,;\t]\s*([^\d,;\t].*)$/);
      if (csvMatch) {
        addEntry(csvMatch[1], csvMatch[2].replace(/^"|"$/g, ''));
        continue;
      }
      // Otherwise split tokens on comma/semicolon/whitespace
      const tokens = line.split(/[\s,;，；]+/);
      for (const tok of tokens) {
        if (!tok) continue;
        // Extract appId if user pasted a Steam store link inside a batch list
        const linkMatch = tok.match(/^https?:\/\/store\.steampowered\.com\/app\/([1-9]\d{0,9})(?:\/|$)/i);
        if (linkMatch) {
          addEntry(linkMatch[1]);
        } else {
          addEntry(tok.normalize('NFKC'));
        }
      }
    }
  }

  const all = [...byId.values()];
  const truncated = all.length > MAX_IMPORT_GAMES;
  const games = truncated ? all.slice(0, MAX_IMPORT_GAMES) : all;
  if (games.length === 0) {
    return {
      games: [],
      rejectedCount,
      truncated: false,
      error: '未解析到有效的 Steam AppID（应为正整数，如 2050650）。',
    };
  }
  return { games, rejectedCount, truncated };
}

export function getDlcStatusKey(gameAppId: number, entitlementId: string): string {
  return `${gameAppId}:${entitlementId}`;
}

/**
 * Returns non-base, non-free, non-cross-game entitlements whose ownership cannot be inferred
 * from a base-game inventory import alone.
 */
export function getConfirmableDlcEntitlements(game: GameRecord) {
  return game.entitlements.filter(
    (e) =>
      !e.isCrossGame && !e.isUnlisted && !e.isPlayableComponent && !['timed','unavailable','upcoming'].includes(e.availability??'') &&
      e.id !== game.baseEntitlementId &&
      e.category !== 'base' &&
      !e.isFree &&
      !e.includedInBase,
  );
}

export interface DlcConfirmationSummary {
  isBaseImported: boolean;
  ownedCount: number;
  unownedCount: number;
  unknownCount: number;
  unknownIds: string[];
}

/**
 * Summarizes DLC confirmation status for an imported game.
 * CRITICAL RULE: Missing or unconfirmed entries default to `'unknown'`, NEVER `'unowned'`.
 */
export function summarizeDlcConfirmation(
  game: GameRecord,
  library: ImportedLibraryState | null | undefined,
  directOwnedIds: string[],
): DlcConfirmationSummary {
  const isBaseImported = Boolean(library?.games.some((g) => g.appId === game.appId));
  if (!isBaseImported) {
    return { isBaseImported: false, ownedCount: 0, unownedCount: 0, unknownCount: 0, unknownIds: [] };
  }
  const directSet = new Set(directOwnedIds);
  const confirmables = getConfirmableDlcEntitlements(game);
  let ownedCount = 0;
  let unownedCount = 0;
  const unknownIds: string[] = [];

  for (const ent of confirmables) {
    if (directSet.has(ent.id)) {
      ownedCount++;
      continue;
    }
    const status = library?.dlcStatus[getDlcStatusKey(game.appId, ent.id)] ?? 'unknown';
    if (status === 'owned') ownedCount++;
    else if (status === 'unowned') unownedCount++;
    else unknownIds.push(ent.id);
  }

  return {
    isBaseImported: true,
    ownedCount,
    unownedCount,
    unknownCount: unknownIds.length,
    unknownIds,
  };
}

/**
 * Merges newly imported games into an existing local ImportedLibraryState without wiping
 * previously confirmed DLC statuses (new games keep all DLCs as `'unknown'` by default).
 */
export function mergeImportedLibrary(
  existing: ImportedLibraryState | null | undefined,
  incoming: ImportedGameEntry[],
  meta: { source: 'steam_api' | 'batch'; steamId64?: string; vanity?: string; nowIso?: string },
): ImportedLibraryState {
  const byId = new Map<number, ImportedGameEntry>();
  for (const g of existing?.games ?? []) {
    if (isValidAppId(g.appId)) byId.set(g.appId, g);
  }
  for (const g of incoming) {
    if (!isValidAppId(g.appId)) continue;
    const prev = byId.get(g.appId);
    byId.set(g.appId, {
      appId: g.appId,
      name: g.name ?? prev?.name,
      playtimeMinutes: g.playtimeMinutes ?? prev?.playtimeMinutes,
    });
  }
  const games = [...byId.values()].slice(0, MAX_IMPORT_GAMES);
  return {
    source: meta.source,
    steamId64: meta.steamId64 ?? existing?.steamId64,
    vanity: meta.vanity ?? existing?.vanity,
    importedAt: meta.nowIso ?? new Date().toISOString(),
    games,
    dlcStatus: { ...(existing?.dlcStatus ?? {}) },
  };
}
