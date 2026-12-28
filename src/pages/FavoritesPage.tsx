import type { GameRecord, ManualQuotesMap, StoreRegion } from '../types/catalog';
import type { RecentGameItem, SavedGameSelection } from '../lib/storage';
import type { ImportedLibraryState } from '../lib/steamInventory';
import { GameTile } from '../components/GameTile';
import { InventoryImportPanel } from '../components/InventoryImportPanel';
import { ShoppingListPanel } from '../components/ShoppingListPanel';

interface FavoritesPageProps {
  favoriteLimit:number;
  onMore:()=>void;
  failed:number[];
  onRetry:()=>void;
  games: GameRecord[];
  region: StoreRegion;
  favoriteIds: number[];
  recentIds: number[];
  recentItems: RecentGameItem[];
  savedGames: Record<string, SavedGameSelection>;
  manualQuotes: ManualQuotesMap;
  importedLibrary: ImportedLibraryState | null;
  onSaveLibrary: (next: ImportedLibraryState) => void;
  onRemoveImportedGame: (appId: number) => void;
  onClearLibrary: () => void;
  onRemoveFavorite: (appId: number) => void;
  onRemoveRecent: (appId: number) => void;
  onClearAll: () => void;
  onNavigate: (path: string) => void;
}

export function FavoritesPage({
  games,
  failed,
  favoriteLimit,
  onMore,
  onRetry,
  region,
  favoriteIds,
  recentIds,
  recentItems,
  savedGames,
  manualQuotes,
  importedLibrary,
  onSaveLibrary,
  onRemoveImportedGame,
  onClearLibrary,
  onRemoveFavorite,
  onRemoveRecent,
  onClearAll,
  onNavigate,
}: FavoritesPageProps) {
  const favorites = favoriteIds
    .map((id) => games.find((g) => g.appId === id))
    .filter((g): g is GameRecord => Boolean(g));

  const recents: RecentGameItem[] = (() => {
    const out: RecentGameItem[] = [];
    const seen = new Set<number>();
    for (const item of recentItems) {
      if (seen.has(item.appId)) continue;
      seen.add(item.appId);
      out.push(item);
    }
    for (const id of recentIds) {
      if (seen.has(id)) continue;
      const g = games.find((x) => x.appId === id);
      if (g) {
        seen.add(id);
        out.push({ appId: g.appId, title: g.nameZh, visitedAt: '' });
      }
    }
    return out;
  })();

  return (
    <>
      <section className="band-dark" style={{ paddingBlock: '48px' }}>
        <div className="container" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
          <div>
            <h1 className="display-lg">收藏与最近查看</h1>
            <p className="caption-md body-mute-dark" style={{ margin: '8px 0 0' }}>
              全部记录仅保存在当前浏览器中，可逐项移除或一键清空。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary-dark btn-compact"
            onClick={onClearAll}
          >
            清空全部本地记录
          </button>
        </div>
      </section>

      <section className="band-light">
        <div className="container" style={{ display: 'flex', flexDirection: 'column', gap: '48px' }}>
          <InventoryImportPanel
            library={importedLibrary}
            onSaveLibrary={onSaveLibrary}
            onRemoveImportedGame={onRemoveImportedGame}
            onClearLibrary={onClearLibrary}
            onNavigate={onNavigate}
          />

          {!!failed.length && (
            <div className="notice-bar notice-warn" role="status">
              有 {failed.length} 款游戏未能刷新，暂时只比较有效报价。
              <button className="btn btn-primary btn-compact" onClick={onRetry}>重试</button>
            </div>
          )}
          <ShoppingListPanel
            games={games}
            region={region}
            savedGames={savedGames}
            manualQuotes={manualQuotes}
            onNavigate={onNavigate}
          />

          <div>
            <h2 className="display-md" style={{ marginBottom: '24px' }}>
              我的收藏（{favoriteIds.length}）
            </h2>
            {favoriteIds.length>favoriteLimit && (
              <button className="btn btn-secondary-light btn-compact" onClick={onMore}>继续加载收藏</button>
            )}
            {favoriteIds.slice(0,favoriteLimit).filter(id=>!favorites.some(g=>g.appId===id)).map(id=>(
              <div className="support-row" key={id}>
                <a href={'/game/'+id+'/'}>{recentItems.find(x=>x.appId===id)?.title??'AppID '+id}</a>
                <span>{failed.includes(id)?'暂未取得详情':'正在核对商店价格…'}</span>
                <button className="btn btn-secondary-light btn-compact" onClick={()=>onRemoveFavorite(id)}>取消收藏</button>
              </div>
            ))}
            {favoriteIds.length === 0 ? (
              <div className="notice-bar">
                还没有收藏游戏。进入任意游戏详情页点击「收藏」，方便下次直接看补齐价。
              </div>
            ) : (
              <div className="game-grid">
                {favorites.map((game) => (
                  <div key={game.appId} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <GameTile game={game} region={region} onNavigate={onNavigate} />
                    <button
                      type="button"
                      className="btn btn-secondary-light btn-compact"
                      onClick={() => onRemoveFavorite(game.appId)}
                    >
                      取消收藏
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h2 className="display-md" style={{ marginBottom: '16px' }}>
              最近查看（{recents.length}）
            </h2>
            {recents.length === 0 ? (
              <div className="notice-bar">暂无最近浏览记录。</div>
            ) : (
              <div style={{ borderTop: '1px solid var(--color-hairline-light)' }}>
                {recents.map((item) => (
                  <div key={item.appId} className="support-row">
                    <a
                      href={`/game/${item.appId}/`}
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigate(`/game/${item.appId}/`);
                      }}
                      style={{ fontWeight: 600, color: 'var(--color-ink)' }}
                    >
                      {item.title} <span className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>(AppID {item.appId})</span>
                    </a>
                    <button
                      type="button"
                      className="btn btn-secondary-light btn-compact"
                      onClick={() => onRemoveRecent(item.appId)}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
