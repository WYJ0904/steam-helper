// Pure Steam catalog input parser & IStoreService/GetAppList/v1 client (server & shared).
// Ported from V1.2 reference with strict TypeScript types. No arbitrary URL forwarding.

const ENDPOINT = 'https://api.steampowered.com/IStoreService/GetAppList/v1/';

const isValidId = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4294967295;

const parseId = (s: string): number | null => {
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return isValidId(n) ? n : null;
};

export type ResolvedSteamInput =
  | { kind: 'app' | 'sub' | 'bundle'; id: number }
  | { kind: 'text'; query: string };

export function normalizeSearchKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

/**
 * Punctuation- and whitespace-stripped comparison key for symbol/spacing-insensitive
 * matching (e.g. "赛博朋克2077" vs "赛博朋克 2077", "地铁:离乡" vs "地铁：离乡").
 * Strips Unicode trademark/symbol codepoints (™, ®, ©, ℠) BEFORE NFKC so ™ is not
 * expanded into ASCII "tm", while preserving normal English letters like "TM" / "TMNT".
 */
export function normalizeCompactKey(text: string): string {
  return text
    .replace(/[™®©℠]/gu, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * Computes the smallest exclusive Unicode code-point upper bound for a non-empty prefix,
 * matching SQLite BINARY collation (UTF-8 byte order == Unicode scalar value order).
 * Returns null only when every code point in `prefix` is U+10FFFF (or prefix is empty).
 */
export function getPrefixUpperBound(prefix: string): string | null {
  if (!prefix) return null;
  const cps = Array.from(prefix, (ch) => ch.codePointAt(0)!);
  for (let i = cps.length - 1; i >= 0; i--) {
    const cp = cps[i];
    if (cp < 0x10ffff) {
      // Skip UTF-16 surrogate gap (U+D800..U+DFFF) so output is always valid UTF-8
      const next = cp === 0xd7ff ? 0xe000 : cp + 1;
      return String.fromCodePoint(...cps.slice(0, i), next);
    }
  }
  return null;
}

export interface ParameterizedSql {
  sql: string;
  params: Array<string | number>;
}

/** Only use the trigram table after the importer verified this exact catalog version. */
export function buildCatalogSubstringQuery(
  version: string, indexedVersion: string | undefined, value: string, limit: 10 | 20,
): ParameterizedSql {
  if (version === indexedVersion && Array.from(value).length >= 3) {
    // Bind a literal phrase, including embedded quotes. Never treat user input as FTS syntax.
    const phrase = '"' + value.replaceAll('"', '""') + '"';
    return {
      sql: `SELECT a.appid, a.name, a.name_zh, a.aliases, a.app_type, a.release_year, a.status
            FROM catalog_fts AS f CROSS JOIN catalog_apps AS a
            WHERE catalog_fts MATCH ? AND f.version = ? AND a.version = f.version AND a.appid = f.appid
            LIMIT ?`,
      params: [phrase, version, limit],
    };
  }
  const pattern = '%' + escapeSqlLike(value) + '%';
  return {
    sql: `SELECT appid, name, name_zh, aliases, app_type, release_year, status
          FROM catalog_apps WHERE version = ?
          AND (name_norm LIKE ? ESCAPE '\\' OR name_zh LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\')
          LIMIT ?`,
    params: [version, pattern, pattern, pattern, limit],
  };
}

/**
 * Builds parameterized SQLite queries tailored to the existing BINARY indexes in
 * migrations/0001_v12_catalog.sql:
 *   - idx_catalog_apps_norm (version, name_norm)
 *   - idx_catalog_apps_zh   (version, name_zh)
 *   - idx_catalog_apps_appid (version, appid)
 * Splits columns so SQLite avoids OR/LIKE full-version scans and orders only by the
 * indexed column to stop after LIMIT without a temp B-tree sort.
 */
export function buildCatalogExactQuery(
  version: string,
  column: 'name_norm' | 'name_zh',
  value: string,
  limit = 20,
): ParameterizedSql {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  return {
    sql: `SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND ${column} = ? LIMIT ${safeLimit}`,
    params: [version, value],
  };
}

export function buildCatalogPrefixQuery(
  version: string,
  column: 'name_norm' | 'name_zh',
  prefix: string,
  limit = 20,
): ParameterizedSql {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const upper = getPrefixUpperBound(prefix);
  if (upper !== null) {
    return {
      sql: `SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND ${column} >= ? AND ${column} < ? ORDER BY ${column} ASC LIMIT ${safeLimit}`,
      params: [version, prefix, upper],
    };
  }
  return {
    sql: `SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND ${column} >= ? ORDER BY ${column} ASC LIMIT ${safeLimit}`,
    params: [version, prefix],
  };
}

/**
 * Checks whether `needle` appears in `haystack` without cutting off a trailing number
 * inside a larger number (e.g. "4" matches "re4r" / "生化危机4", not "生化危机40").
 */
export function hasNumericTokenBoundary(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (!/\d$/.test(needle)) return true;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    const nextChar = haystack[idx + needle.length];
    if (nextChar === undefined || !/\d/.test(nextChar)) return true;
    idx = haystack.indexOf(needle, idx + 1);
  }
  return false;
}

/**
 * Escapes SQLite LIKE wildcard characters (`\`, `%`, `_`) for use with `ESCAPE '\'`.
 */
export function escapeSqlLike(literal: string): string {
  return literal.replace(/[\\%_]/g, '\\$&');
}

export function resolveInput(value: unknown): ResolvedSteamInput | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) {
    return null;
  }
  let q = value.trim();
  if (!q) return null;

  const explicit = q.normalize('NFKC').match(/^(?:steam\s+)?app\s*id\s*[:#=]?\s*(\d+)$/i);
  if (explicit) {
    const id = parseId(explicit[1]);
    return id ? {kind:'app',id} : null;
  }

  // Allow pure fullwidth/halfwidth digit AppIDs from Chinese IME (never NFKC-fold URLs before host checks)
  if (/^[0-9０-９]+$/u.test(q)) {
    const id = parseId(q.normalize('NFKC'));
    return id ? { kind: 'app', id } : null;
  }

  if (/^store\.steampowered\.com\//i.test(q)) {
    q = 'https://' + q;
  }

  if (/^(?:https?:|\/\/)|:\/\//i.test(q)) {
    if (!/^https?:\/\/store\.steampowered\.com\//i.test(q) || q.includes('\\')) {
      return null;
    }
    let url: URL;
    try {
      url = new URL(q);
    } catch {
      return null;
    }
    if (url.hostname !== 'store.steampowered.com' || url.username || url.password || url.port) {
      return null;
    }
    const m = url.pathname.match(/^\/(app|sub|bundle)\/([1-9]\d{0,9})(?:\/[^/]*)?\/?$/i);
    if (!m) return null;
    const id = parseId(m[2]);
    return id ? { kind: m[1].toLowerCase() as 'app' | 'sub' | 'bundle', id } : null;
  }

  if (q.length > 128 || /^[a-z][a-z\d+.-]*:(?:\/|data:)|^(?:javascript|file|data):/i.test(q)) {
    return null;
  }

  return { kind: 'text', query: normalizeSearchKey(q) };
}

export interface NormalizedSteamApp {
  appid: number;
  name: string;
  last_modified: number | null;
  price_change_number: number | null;
}

export function normalizeApp(x: unknown): NormalizedSteamApp | null {
  const row = x as Record<string, unknown>;
  if (!isValidId(row?.appid) || typeof row.name !== 'string') {
    throw new Error('Bad Steam row');
  }
  const title = row.name.trim();
  if (!title) return null;
  return {
    appid: row.appid,
    name: title,
    last_modified: typeof row.last_modified === 'number' ? row.last_modified : null,
    price_change_number: typeof row.price_change_number === 'number' ? row.price_change_number : null,
  };
}

export async function* fetchPages({
  key,
  fetcher = fetch,
  since = 0,
  cursor = 0,
  pageSize = 10000,
  dlc = false,
  maxPages = 500,
}: {
  key: string;
  fetcher?: typeof fetch;
  since?: number;
  cursor?: number;
  pageSize?: number;
  dlc?: boolean;
  maxPages?: number;
}) {
  if (!key?.trim()) throw new Error('Set STEAM_WEB_API_KEY on server only');
  if (
    !isValidId(pageSize) ||
    pageSize > 50000 ||
    !(since === 0 || isValidId(since)) ||
    !(cursor === 0 || isValidId(cursor))
  ) {
    throw new Error('Bad sync arguments');
  }

  for (let i = 0; i < maxPages; i++) {
    const args: Record<string, unknown> = {
      include_games: !dlc,
      include_dlc: dlc,
      max_results: pageSize,
      last_appid: cursor,
    };
    if (since) args.if_modified_since = since;
    const uri = new URL(ENDPOINT);
    uri.searchParams.set('input_json', JSON.stringify(args));
    const res = await fetcher(uri, {
      headers: { 'x-webapi-key': key.trim() },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) {
      throw Object.assign(new Error('Steam HTTP ' + res.status), {
        status: res.status,
        retryAfter: res.headers?.get('retry-after'),
      });
    }
    const json = (await res.json()) as { response?: Record<string, unknown> };
    const body = json?.response;
    if (
      !body ||
      (!Array.isArray(body.apps) &&
        !(Object.keys(body).length === 0 || (body.have_more_results === false && body.apps === undefined)))
    ) {
      throw new Error('Unexpected catalog response');
    }
    const raw = (body.apps as Array<{ appid: number; name: string }> | undefined) ?? [];
    if (!raw.length) {
      if (body.have_more_results) throw new Error('Empty page with more results');
      return;
    }
    const next = raw[raw.length - 1].appid;
    if (
      !isValidId(next) ||
      next <= cursor ||
      raw.some((app, k) => app.appid <= (k ? raw[k - 1].appid : cursor))
    ) {
      throw new Error('Invalid or non-advancing cursor');
    }
    const rows = raw.map(normalizeApp).filter((r): r is NormalizedSteamApp => r !== null);
    yield { rows, cursor: next, skipped: raw.length - rows.length };
    if (body.have_more_results === false) return;
    cursor = next;
  }
  throw new Error('Page limit reached without completion');
}
