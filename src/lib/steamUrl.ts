const ALLOWED_STEAM_HOSTS = new Set([
  'store.steampowered.com',
  'steampowered.com',
]);

export type ParsedSteamInput =
  | { kind: 'appId'; appId: number; canonicalUrl: string }
  | { kind: 'query'; text: string }
  | { kind: 'invalid_url'; reason: string };

/**
 * Strictly parses user search input for Steam AppID or allowlisted Steam store URLs.
 * NEVER fetches arbitrary user-provided URLs on the server or client.
 */
export function parseSteamInput(raw: string): ParsedSteamInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'query', text: '' };
  }

  // Pure numeric AppID (reasonable Steam range)
  if (/^\d{1,10}$/.test(trimmed)) {
    const appId = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(appId) && appId > 0) {
      return {
        kind: 'appId',
        appId,
        canonicalUrl: `https://store.steampowered.com/app/${appId}/`,
      };
    }
  }

  // Looks like a URL or domain
  if (/^https?:\/\//i.test(trimmed) || /^(?:store\.)?steampowered\.com\//i.test(trimmed)) {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      return { kind: 'invalid_url', reason: '无法识别该链接格式，请输入游戏名、AppID 或 Steam 商店链接。' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { kind: 'invalid_url', reason: '仅支持 http/https 的 Steam 商店链接。' };
    }

    if (!ALLOWED_STEAM_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { kind: 'invalid_url', reason: '出于安全考虑，仅解析 store.steampowered.com 的商品链接。' };
    }

    const appMatch = parsed.pathname.match(/^\/app\/(\d{1,10})(?:\/|$)/i);
    if (appMatch) {
      const appId = Number.parseInt(appMatch[1], 10);
      if (Number.isSafeInteger(appId) && appId > 0) {
        return {
          kind: 'appId',
          appId,
          canonicalUrl: `https://store.steampowered.com/app/${appId}/`,
        };
      }
    }

    return {
      kind: 'invalid_url',
      reason: '该 Steam 链接不包含可识别的 /app/数字ID，请改用游戏主页面链接或中文/英文名。',
    };
  }

  return { kind: 'query', text: trimmed };
}

export function buildSteamSearchUrl(query: string): string {
  const safe = query.trim().slice(0, 120);
  return `https://store.steampowered.com/search/?term=${encodeURIComponent(safe)}&l=schinese`;
}

export function isSafeSteamStoreUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'store.steampowered.com';
  } catch {
    return false;
  }
}
