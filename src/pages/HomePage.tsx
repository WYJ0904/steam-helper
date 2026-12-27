import { useEffect, useState } from 'react';
import type { GameRecord, StoreRegion } from '../types/catalog';
import type { RecentGameItem } from '../lib/storage';
import { SearchBar } from '../components/SearchBar';
import { REGION_CONFIG } from '../solver/recommend';

interface HomePageProps {
  games: GameRecord[];
  region: StoreRegion;
  recentIds: number[];
  recentItems: RecentGameItem[];
  onNavigate: (path: string) => void;
  onSelectGame: (appId: number) => void;
}

export function HomePage({
  games,
  region,
  recentIds,
  recentItems,
  onNavigate,
  onSelectGame,
}: HomePageProps) {
  const [searchableGames, setSearchableGames] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/coverage')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { searchableGames?: number } | null) => {
        if (
          !cancelled &&
          data &&
          typeof data.searchableGames === 'number' &&
          Number.isFinite(data.searchableGames) &&
          data.searchableGames > 0
        ) {
          setSearchableGames(data.searchableGames);
        }
      })
      .catch(() => {
        // Keep honest generic hint when count cannot be loaded
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Merge rich recentItems (supports dynamic games) with legacy recentIds for curated games
  const recentEntries: RecentGameItem[] = (() => {
    const out: RecentGameItem[] = [];
    const seen = new Set<number>();
    for (const item of recentItems) {
      if (seen.has(item.appId)) continue;
      seen.add(item.appId);
      out.push(item);
    }
    for (const id of recentIds) {
      if (seen.has(id)) continue;
      const curated = games.find((g) => g.appId === id);
      if (curated) {
        seen.add(id);
        out.push({ appId: curated.appId, title: curated.nameZh, visitedAt: '' });
      }
    }
    return out.slice(0, 10);
  })();

  const countText =
    searchableGames !== null
      ? `可搜索 ${searchableGames.toLocaleString('zh-CN')} 款 Steam 游戏`
      : '全库 Steam 游戏实时检索';

  return (
    <div className="home-page-shell">
      {/* Band 1: Dark full-bleed search-centered hero */}
      <section
        className={`band-dark hero-band hero-search-band${recentEntries.length === 0 ? ' is-solo' : ''}`}
        aria-labelledby="hero-heading"
      >
        <div className="container">
          <div className="hero-search-center">
            <h1 id="hero-heading" className="display-xl hero-headline">
              Steam 版本怎么选？
            </h1>
            <p className="hero-lead">
              勾选已有内容，算出还差多少钱。
            </p>

            <SearchBar
              games={games}
              region={region}
              onSelectGame={onSelectGame}
              onNavigate={onNavigate}
              placeholder="输入游戏名、AppID 或 Steam 商店链接"
            />

            <div className="hero-stats-row caption-sm" aria-live="polite">
              <span>{countText}</span>
              <span aria-hidden="true">·</span>
              <span>{REGION_CONFIG[region].label}</span>
              <span aria-hidden="true">·</span>
              <span>支持游戏名、AppID、商店链接</span>
            </div>
          </div>
        </div>
      </section>

      {/* Only render recent browsing history when the user actually has history (no empty placeholder!) */}
      {recentEntries.length > 0 && (
        <section className="band-light" aria-labelledby="recent-heading" style={{ paddingBlock: '48px' }}>
          <div className="container">
            <div className="section-header" style={{ marginBottom: '16px' }}>
              <h2 id="recent-heading" className="heading-lg">
                最近查看
              </h2>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {recentEntries.map((item) => (
                <a
                  key={item.appId}
                  href={`/game/${item.appId}/`}
                  className="btn btn-secondary-light btn-compact"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(`/game/${item.appId}/`);
                  }}
                >
                  {item.title}
                </a>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
