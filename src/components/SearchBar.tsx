import { useEffect, useId, useRef, useState } from 'react';
import type { CurrencyCode, GameRecord, StoreRegion } from '../types/catalog';
import { searchGames } from '../lib/search';
import { resolveInput } from '../lib/steamIndex';
import { buildSteamSearchUrl } from '../lib/steamUrl';
import { formatMoney } from '../lib/format';

interface ApiSearchHit {
  appid: number;
  name: string;
  nameZh?: string | null;
  type: string;
  source: 'curated' | 'index' | 'live';
  reason: string;
  releaseYear?: number | null;
  priceMinor?: number | null;
  currency?: CurrencyCode | null;
}

interface SearchBarProps {
  games: GameRecord[];
  region: StoreRegion;
  onSelectGame: (appId: number) => void;
  onNavigate?: (path: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

export function SearchBar({
  games,
  region,
  onSelectGame,
  onNavigate,
  placeholder = '游戏名、AppID 或商店链接',
  autoFocus = false,
}: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [composing, setComposing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  const [apiResultsState, setApiResultsState] = useState<{ key: string; hits: ApiSearchHit[] } | null>(null);
  const [directTarget, setDirectTarget] = useState<{ kind: 'app' | 'sub' | 'bundle'; id: number; canonicalUrl: string } | null>(null);
  const [invalidReason, setInvalidReason] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const abortRef = useRef<AbortController | null>(null);

  const localMatches = query.trim()
    ? searchGames(games, query).map((m): ApiSearchHit => {
        return {
          appid: m.game.appId,
          name: m.game.nameEn,
          nameZh: m.game.nameZh,
          type: 'game',
          source: 'curated',
          reason: m.reason,
        };
      })
    : [];

  // Debounced /api/search call (IME-safe + cancels stale requests!)
  useEffect(() => {
    setFailed(false);
    if (composing) return;
    const trimmed = query.trim();
    const requestKey = `${region}:${trimmed}`;
    if (!trimmed) {
      setApiResultsState(null);
      setDirectTarget(null);
      setInvalidReason(null);
      setLoading(false);
      abortRef.current?.abort();
      return;
    }

    const resolved = resolveInput(trimmed);
    if (!resolved) {
      setApiResultsState({ key: requestKey, hits: [] });
      setDirectTarget(null);
      setInvalidReason('仅支持游戏名、数字 AppID 或 store.steampowered.com 商品链接。');
      setLoading(false);
      abortRef.current?.abort();
      return;
    }

    setInvalidReason(null);
    if (resolved.kind === 'app' || resolved.kind === 'sub' || resolved.kind === 'bundle') {
      setDirectTarget({
        kind: resolved.kind,
        id: resolved.id,
        canonicalUrl: `https://store.steampowered.com/${resolved.kind}/${resolved.id}/`,
      });
    } else {
      setDirectTarget(null);
    }

    abortRef.current?.abort();
    setLoading(true);
    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}&region=${region}`,
          { signal: AbortSignal.any([ctrl.signal,AbortSignal.timeout(10000)]) },
        );
        if(ctrl.signal.aborted)return;
        if (!res.ok) {
          if (res.status === 400) {
            const errJson = (await res.json()) as { invalidReason?: string };
            if(ctrl.signal.aborted)return;
            setInvalidReason(errJson.invalidReason || '输入格式无法识别。');
            setApiResultsState({ key: requestKey, hits: [] });
          } else {
            setFailed(true);
            setApiResultsState(null);
          }
          return;
        }
        const data = (await res.json()) as {
          results?: ApiSearchHit[];
          liveFailed?:boolean;
          localFailed?:boolean;
          directInput?: { kind: 'app' | 'sub' | 'bundle'; id: number; canonicalUrl: string };
        };
        if (ctrl.signal.aborted || abortRef.current !== ctrl) return;
        setFailed(!!data.liveFailed || !!data.localFailed);
        if (data.directInput) setDirectTarget(data.directInput);
        setApiResultsState({ key: requestKey, hits: Array.isArray(data.results) ? data.results : [] });
      } catch (err) {
        if (!ctrl.signal.aborted && (err as Error).name !== 'AbortError' && abortRef.current === ctrl) {
          setFailed(true);
          setApiResultsState(null);
        }
      } finally {
        if (!ctrl.signal.aborted && abortRef.current === ctrl) setLoading(false);
      }
    }, resolved.kind === 'text' ? 220 : 40);

    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, region, composing,retry]);

  const currentRequestKey = `${region}:${query.trim()}`;
  const effectiveHits: ApiSearchHit[] = query.trim()
    ? apiResultsState !== null && apiResultsState.key === currentRequestKey
      ? apiResultsState.hits
      : localMatches
    : [];

  const showDropdown = open && query.trim().length > 0;

  const navigateTarget = (kind: 'app' | 'sub' | 'bundle', id: number) => {
    setOpen(false);
    if (kind === 'app') {
      onSelectGame(id);
    } else if (onNavigate) {
      onNavigate(`/${kind}/${id}/`);
    } else {
      window.location.href = `/${kind}/${id}/`;
    }
  };

  const commitSelection = (index: number) => {
    if (invalidReason) return;
    if(index===0 && directTarget?.kind==='app' && !/^\d+$/.test(query.normalize('NFKC').trim())){
      navigateTarget('app',directTarget.id);
    } else if (effectiveHits[index]) {
      navigateTarget('app', effectiveHits[index].appid);
    } else if (directTarget) {
      navigateTarget(directTarget.kind, directTarget.id);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (composing) return;
    if (invalidReason) {
      setOpen(true);
      return;
    }
    if (directTarget && (directTarget.kind === 'sub' || directTarget.kind === 'bundle')) {
      navigateTarget(directTarget.kind, directTarget.id);
      return;
    }
    if (effectiveHits.length > 0) {
      commitSelection(Math.min(activeIndex, effectiveHits.length - 1));
    } else if (directTarget) {
      navigateTarget(directTarget.kind, directTarget.id);
    } else if (query.trim()) {
      setOpen(true);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (effectiveHits.length === 0 ? 0 : (prev + 1) % effectiveHits.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (effectiveHits.length === 0 ? 0 : (prev - 1 + effectiveHits.length) % effectiveHits.length));
    } else if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
    } else if (e.key === 'Enter' && open && effectiveHits.length > 0) {
      e.preventDefault();
      commitSelection(activeIndex);
    }
  };

  const sourceTag = (src: ApiSearchHit['source']) => {
    if (src === 'curated') return '已核实';
    if (src === 'index') return '全库';
    return '实时';
  };

  return (
    <div
      className="search-wrap"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <form className="hero-search-bar" role="search" onSubmit={handleSubmit}>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#6b6b6b"
          strokeWidth="2"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <label htmlFor={`${listboxId}-input`} className="sr-only">
          搜索 Steam 游戏
        </label>
        <input
          ref={inputRef}
          id={`${listboxId}-input`}
          type="search"
          className="hero-search-input"
          value={query}
          placeholder={placeholder}
          autoFocus={autoFocus}
          autoComplete="off"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            showDropdown && effectiveHits[activeIndex]
              ? `${listboxId}-opt-${activeIndex}`
              : undefined
          }
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={handleKeyDown}
        />
        <button type="submit" className="hero-search-submit">
          查找
        </button>
      </form>

      {showDropdown && (
        <ul id={listboxId} className="search-dropdown" role="listbox" aria-label="游戏搜索候选">
          {invalidReason ? (
            <li className="search-option" role="option" aria-selected="false" style={{ cursor: 'default' }}>
              <span style={{ color: 'var(--color-warning)', fontSize: 'var(--text-caption-md)' }}>
                {invalidReason}
              </span>
            </li>
          ) : (
            <>
              {directTarget && (directTarget.kind === 'sub' || directTarget.kind === 'bundle') && (
                <li
                  role="option"
                  aria-selected="true"
                  className="search-option"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    navigateTarget(directTarget.kind, directTarget.id);
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      直达{directTarget.kind === 'sub' ? '程序包' : '捆绑包'} {directTarget.kind}/{directTarget.id}
                    </div>
                    <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                      非游戏本体 ID，点击查看该商品详情与商店链接
                    </div>
                  </div>
                  <span className="tag tag-soft">{directTarget.kind}</span>
                </li>
              )}

              {directTarget && directTarget.kind === 'app' && !effectiveHits.some((h) => h.appid === directTarget.id) && (
                <li
                  role="option"
                  aria-selected={effectiveHits.length === 0}
                  className="search-option"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    navigateTarget('app', directTarget.id);
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>实时查询 AppID {directTarget.id}</div>
                    <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                      点击直接前往 Steam 商店信息查询
                    </div>
                  </div>
                  <span className="tag tag-blue">实时查询</span>
                </li>
              )}

              {effectiveHits.map((m, idx) => (
                <li
                  key={m.appid}
                  id={`${listboxId}-opt-${idx}`}
                  role="option"
                  aria-selected={idx === activeIndex}
                  className="search-option"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitSelection(idx);
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: 'var(--color-ink)', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span>{m.nameZh || m.name}</span>
                      <span className={`tag ${m.source === 'curated' ? 'tag-blue' : 'tag-soft'}`}>
                        {sourceTag(m.source)}
                      </span>
                    </div>
                    <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                      {m.nameZh && m.nameZh !== m.name ? `${m.name} · ` : ''}
                      AppID {m.appid}
                      {m.releaseYear ? ` · ${m.releaseYear}` : ''} · {m.reason}
                    </div>
                  </div>
                  <span className="search-option-meta price-num">
                    {m.priceMinor !== null && m.priceMinor !== undefined && m.currency
                      ? formatMoney(m.priceMinor, m.currency)
                      : '查看详情'}
                  </span>
                </li>
              ))}

              {loading && (
                <li role="status" style={{ padding: '12px 16px', color: 'var(--color-mute-light)' }}>
                  正在检索 Steam 目录…
                </li>
              )}

              {failed && !loading && (
                <li className="search-option" role="status">
                  暂时无法查全 Steam 结果。
                  <button type="button" className="btn btn-primary btn-compact"
                    onMouseDown={e=>e.preventDefault()} onClick={()=>setRetry(x=>x+1)}>重试</button>
                </li>
              )}
              {!failed && !loading && effectiveHits.length === 0 && !directTarget && (
                <li className="search-option" role="option" aria-selected="false" style={{ cursor: 'default', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>暂未搜到「{query.trim()}」</div>
                    <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                      可直接粘贴 Steam 商店链接或数字 AppID 发起按需查询。
                    </div>
                  </div>
                  <a
                    href={buildSteamSearchUrl(query)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-commerce btn-compact"
                  >
                    去 Steam 搜索
                  </a>
                </li>
              )}
            </>
          )}
        </ul>
      )}
    </div>
  );
}
