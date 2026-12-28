import { useEffect, useMemo, useState } from 'react';
import { GAMES, getGameByAppId } from './data/catalog';
import type { GameRecord, GoalId, ManualQuotesMap, StoreRegion } from './types/catalog';
import { MULTI_REGION_META } from './lib/regions';
import {
  getDlcStatusKey,
  type DlcOwnershipStatus,
  type ImportedLibraryState,
} from './lib/steamInventory';
import {
  clearAllUserState,
  defaultUserState,
  loadUserState,
  saveUserState,
  type LocalUserState,
  type SavedGameSelection,
} from './lib/storage';
import { parseShareParams } from './lib/share';
import { NavBar } from './components/NavBar';
import { Footer } from './components/Footer';
import { HomePage } from './pages/HomePage';
import { GamePage } from './pages/GamePage';
import { sharedLicenses } from './solver/catalogSelection';
import { DynamicGamePage } from './pages/DynamicGamePage';
import { SubOrBundlePage } from './pages/SubOrBundlePage';
import { FavoritesPage } from './pages/FavoritesPage';
import { NotFoundPage } from './pages/NotFoundPage';

interface AppProps {
  initialPath?: string;
  initialSearch?: string;
}

interface TrialSession {
  appId: number;
  region: StoreRegion;
  selection: SavedGameSelection;
  manualQuotes: ManualQuotesMap;
}

function defaultSelection(goal: GoalId = 'story'): SavedGameSelection {
  return {
    ownedIds: [],
    goal,
    customTargetIds: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizePath(p: string): string {
  if (!p || p === '/') return '/';
  return p.endsWith('/') ? p : `${p}/`;
}

export function App({ initialPath, initialSearch }: AppProps) {
  const [path, setPath] = useState<string>(() =>
    normalizePath(initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/')),
  );
  const [search, setSearch] = useState<string>(() =>
    initialSearch ?? (typeof window !== 'undefined' ? window.location.search : ''),
  );
  const [userState, setUserState] = useState<LocalUserState>(() => defaultUserState());
  const [hydrated, setHydrated] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // Fully isolated ephemeral trial session — NEVER writes to persisted userState unless user explicitly saves!
  const [trialSession, setTrialSession] = useState<TrialSession | null>(null);

  useEffect(() => {
    const loaded = loadUserState();
    const params = new URLSearchParams(window.location.search);
    const isTrial = params.get('trial') === 'own-base';
    if (!isTrial) {
      const share = parseShareParams(window.location.search);
      if (share.region) {
        loaded.region = share.region;
      }
    }
    setUserState(loaded);
    setHydrated(true);

    const onPopState = () => {
      setPath(normalizePath(window.location.pathname));
      setSearch(window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Persist real userState ONLY
  useEffect(() => {
    if (!hydrated) return;
    saveUserState(userState);
  }, [userState, hydrated]);

  const gameMatch = path.match(/^\/game\/(\d+)\/$/);
  const subBundleMatch = path.match(/^\/(sub|bundle)\/(\d+)\/$/);
  const currentAppId = gameMatch ? Number.parseInt(gameMatch[1], 10) : null;
  const currentGame = currentAppId ? getGameByAppId(currentAppId) : undefined;

  useEffect(() => {
    if (!hydrated || !currentGame) {
      setTrialSession(null);
      return;
    }
    const params = new URLSearchParams(search);
    const trial = params.get('trial');
    const share = parseShareParams(search);

    if (trial === 'own-base') {
      const basePreset = currentGame.offers.find(
        (o) =>
          o.isEditionPreset &&
          o.grants.length === 1 &&
          o.grants[0].entitlementId === currentGame.baseEntitlementId,
      );
      setTrialSession({
        appId: currentGame.appId,
        region: share.region ?? userState.region,
        selection: {
          ownedIds: [currentGame.baseEntitlementId],
          presetEditionId: basePreset?.id,
          goal: share.goal ?? 'story',
          customTargetIds: [],
          updatedAt: new Date().toISOString(),
        },
        manualQuotes: {},
      });
      return;
    }

    // Exiting trial -> discard sandbox completely, revealing untouched real record
    setTrialSession(null);
    setUserState((prev) => {
      const nextRecent = [
        currentGame.appId,
        ...prev.recent.filter((id) => id !== currentGame.appId),
      ].slice(0, 10);
      const nextRecentItems = [
        { appId: currentGame.appId, title: currentGame.nameZh, visitedAt: new Date().toISOString() },
        ...prev.recentItems.filter((it) => it.appId !== currentGame.appId),
      ].slice(0, 10);
      const games = { ...prev.games };
      if (share.goal || share.owned || share.target) {
        const existing = games[String(currentGame.appId)] ?? defaultSelection();
        games[String(currentGame.appId)] = {
          ...existing,
          goal: share.goal ?? existing.goal,
          ownedIds: share.owned ?? existing.ownedIds,
          customTargetIds: share.target ?? existing.customTargetIds,
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        ...prev,
        region: share.region ?? prev.region,
        recent: nextRecent,
        recentItems: nextRecentItems,
        games,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, currentGame?.appId, search]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (path === '/') {
      document.title = 'TheWYJ · Steam 版本与 DLC 选购助手';
    } else if (path === '/saved/') {
      document.title = '收藏与最近查看 · TheWYJ Steam 选购助手';
    } else if (currentGame) {
      document.title = `${currentGame.nameZh} 版本与 DLC 怎么买 · TheWYJ`;
    } else if (!currentAppId && !subBundleMatch) {
      document.title = '页面不存在 · TheWYJ Steam 选购助手';
    }
  }, [path, currentGame, currentAppId, subBundleMatch?.[0]]);

  const notify = (msg: string) => {
    setToast(msg);
    if (typeof window !== 'undefined') {
      window.clearTimeout((window as unknown as { __twyjToast?: number }).__twyjToast);
      (window as unknown as { __twyjToast?: number }).__twyjToast = window.setTimeout(
        () => setToast(null),
        2400,
      );
    }
  };

  const navigate = (nextRaw: string) => {
    const next = normalizePath(nextRaw.split('?')[0]);
    const nextSearch = nextRaw.includes('?') ? `?${nextRaw.split('?')[1]}` : '';
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', `${next}${nextSearch}`);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    setPath(next);
    setSearch(nextSearch);
  };

  const hint =
    new URLSearchParams(search).get('launcher') ??
    String((currentAppId && userState.launchers?.[currentAppId]) || '');
  const launcherId =
    /^[1-9]\d{0,9}$/.test(hint) && Number(hint) <= 4294967295 && Number(hint) !== currentAppId
      ? Number(hint)
      : undefined;
  const isTrialMode = Boolean(trialSession && currentGame && trialSession.appId === currentGame.appId);
  const activeRegion = isTrialMode ? trialSession!.region : userState.region;
  const activeManualQuotes = isTrialMode ? trialSession!.manualQuotes : userState.manualQuotes;

  const [regional, setRegional] = useState<Record<string, GameRecord>>({});
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState<number[]>([]);
  const [favoriteLimit, setFavoriteLimit] = useState(10);
  const favoriteKey = path === '/saved/' ? userState.favorites.slice(0, favoriteLimit).join(',') : '';
  useEffect(() => {
    if (!hydrated || (!currentGame && path !== '/saved/')) return;
    const controller = new AbortController();
    const requested = currentGame
      ? [currentGame.appId]
      : [
          ...new Set([
            ...GAMES.slice(0, 2).map((g) => g.appId),
            ...favoriteKey.split(',').filter(Boolean).map(Number),
            ...GAMES.slice(2).map((g) => g.appId),
          ]),
        ];
    setFailed([]);
    const run = async () => {
      for (const id of requested) {
        if (controller.signal.aborted) return;
        const host = userState.launchers?.[id];
        const timeout = AbortSignal.timeout(host || !currentGame ? 45_000 : 25_000);
        try {
          const res = await fetch('/api/games/' + (host ?? id) + '?region=' + activeRegion, {
            signal: AbortSignal.any([controller.signal, timeout]),
          });
          const data = (await res.json()) as {
            game?: GameRecord;
            region?: StoreRegion;
            payload?: { region?: StoreRegion };
          };
          const game = host
            ? data.game?.storeScope?.titles?.find((g) => g.appId === id && g.storeScope?.launcherId === host)
            : data.game;
          if (!res.ok || !game || game.appId !== id || (data.region ?? data.payload?.region) !== activeRegion)
            throw new Error('Missing regional listing');
          if (controller.signal.aborted) return;
          setRegional((prev) => ({ ...prev, [activeRegion + ':' + id]: game }));
        } catch {
          if (controller.signal.aborted) return;
          setFailed((prev) => [...prev, id]);
        }
      }
    };
    void run();
    const timer = window.setTimeout(() => setRefresh((x) => x + 1), 15 * 60_000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [hydrated, currentGame, path, activeRegion, favoriteKey, refresh, userState.launchers]);
  const savedCatalog = useMemo(() => {
    const ids = new Set([...GAMES.map((g) => g.appId), ...userState.favorites]);
    return [...ids]
      .map((id) => regional[activeRegion + ':' + id] ?? getGameByAppId(id))
      .filter((g): g is GameRecord => !!g&&!g.storeScope?.titles);
  }, [regional, activeRegion, userState.favorites]);

  const handleSelectGame = (appId: number) => {
    navigate(`/game/${appId}/`);
  };

  const handleRegionChange = (region: StoreRegion) => {
    const rMeta = MULTI_REGION_META[region];
    if (isTrialMode) {
      setTrialSession((prev) => (prev ? { ...prev, region } : prev));
      notify(`试算区服：${rMeta.label}`);
      return;
    }
    setUserState((prev) => ({ ...prev, region }));
    notify(`已切至${rMeta.label}`);
  };

  const resolveSelectionWithImportedLibrary = (appId: number): SavedGameSelection => {
    const stored = userState.games[String(appId)];
    const isImportedBase = Boolean(userState.importedLibrary?.games.some((g) => g.appId === appId));
    if (stored) return stored;
    if (!isImportedBase) return defaultSelection();
    // Auto-recognize imported base app (works for ALL 211k games, curated + dynamic!) without
    // polluting userState.games — removing/clearing the imported library cleanly removes it!
    const owned = new Set<string>([`app/${appId}`]);
    const prefix = `${appId}:`;
    for (const [k, v] of Object.entries(userState.importedLibrary?.dlcStatus ?? {})) {
      if (k.startsWith(prefix) && v === 'owned') {
        owned.add(k.slice(prefix.length));
      }
    }
    return { ...defaultSelection(), ownedIds: [...owned] };
  };

  const currentSelection = useMemo<SavedGameSelection>(() => {
    if (isTrialMode) return trialSession!.selection;
    if (!currentGame) return defaultSelection();
    return resolveSelectionWithImportedLibrary(currentGame.appId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTrialMode, trialSession, currentGame, userState.games, userState.importedLibrary]);

  const handleUpdateSelection = (next: SavedGameSelection) => {
    if (!currentGame) return;
    if (isTrialMode) {
      // Strictly isolated inside trial sandbox — NEVER touches real userState!
      setTrialSession((prev) => (prev ? { ...prev, selection: next } : prev));
      return;
    }
    setUserState((prev) => ({
      ...prev,
      games: { ...prev.games, [String(currentGame.appId)]: next },
    }));
  };

  const handleClearSelection = () => {
    if (!currentGame) return;
    if (isTrialMode) {
      setTrialSession((prev) =>
        prev ? { ...prev, selection: defaultSelection(), manualQuotes: {} } : prev,
      );
      notify('已重置试算条件');
      return;
    }
    setUserState((prev) => {
      const nextGames = { ...prev.games };
      delete nextGames[String(currentGame.appId)];
      return { ...prev, games: nextGames };
    });
    notify('已清除本游戏记录');
  };

  const handleSaveTrial = () => {
    if (!currentGame || !trialSession) return;
    const savedSel = trialSession.selection;
    const savedQuotes = trialSession.manualQuotes;
    const savedRegion = trialSession.region;
    setUserState((prev) => ({
      ...prev,
      region: savedRegion,
      games: { ...prev.games, [String(currentGame.appId)]: savedSel },
      manualQuotes: { ...prev.manualQuotes, ...savedQuotes },
    }));
    setTrialSession(null);
    navigate(`/game/${currentGame.appId}/`);
    notify('已保存为我的记录');
  };

  const handleExitTrial = () => {
    if (!currentGame) return;
    setTrialSession(null);
    navigate(`/game/${currentGame.appId}/`);
    notify('已退出试算');
  };

  const handleToggleFavorite = () => {
    if (!currentGame) return;
    setUserState((prev) => {
      const exists = prev.favorites.includes(currentGame.appId);
      const favorites = exists
        ? prev.favorites.filter((id) => id !== currentGame.appId)
        : [currentGame.appId, ...prev.favorites];
      notify(exists ? '已取消收藏' : '已加入收藏');
      return { ...prev, favorites };
    });
  };

  const handleSaveLibrary = (next: ImportedLibraryState) => {
    // Store imported library cleanly without mutating userState.games, so BOTH curated & dynamic games
    // auto-detect owned bases AND removing/clearing the library leaves zero stale state!
    setUserState((prev) => ({ ...prev, importedLibrary: next }));
    notify(`已保存 ${next.games.length} 款导入游戏到本机`);
  };

  const handleRemoveImportedGame = (appId: number) => {
    setUserState((prev) => {
      if (!prev.importedLibrary) return prev;
      const prefix = `${appId}:`;
      const dlcStatus = Object.fromEntries(
        Object.entries(prev.importedLibrary.dlcStatus).filter(([k]) => !k.startsWith(prefix)),
      );
      return {
        ...prev,
        importedLibrary: {
          ...prev.importedLibrary,
          games: prev.importedLibrary.games.filter((g) => g.appId !== appId),
          dlcStatus,
        },
      };
    });
    notify('已移除该导入游戏');
  };

  const handleClearLibrary = () => {
    setUserState((prev) => ({ ...prev, importedLibrary: null }));
    notify('已清空导入库存');
  };

  const handleSetDlcStatus = (gameAppId: number, entitlementId: string, status: DlcOwnershipStatus) => {
    setUserState((prev) => {
      if (!prev.importedLibrary) return prev;
      const statusKey = getDlcStatusKey(gameAppId, entitlementId);
      const nextDlcStatus = { ...prev.importedLibrary.dlcStatus, [statusKey]: status };
      const gameKey = String(gameAppId);
      const isImportedBase = prev.importedLibrary.games.some((g) => g.appId === gameAppId);
      const existing =
        prev.games[gameKey] ??
        (isImportedBase ? { ...defaultSelection(), ownedIds: [`app/${gameAppId}`] } : defaultSelection());
      const nextOwned = new Set(existing.ownedIds);
      if (status === 'owned') nextOwned.add(entitlementId);
      else nextOwned.delete(entitlementId);
      return {
        ...prev,
        importedLibrary: { ...prev.importedLibrary, dlcStatus: nextDlcStatus },
        games: {
          ...prev.games,
          [gameKey]: {
            ...existing,
            ownedIds: [...nextOwned],
            presetEditionId: undefined,
            updatedAt: new Date().toISOString(),
          },
        },
      };
    });
    notify(status === 'owned' ? '已标记为已拥有' : status === 'unowned' ? '已确认未购买' : '已标记为未知');
  };

  const handleSaveManualQuote = (offerId: string, priceMinor: number | null,missingIds?:string[]) => {
    const key = `${activeRegion}:${offerId}`;
    if (isTrialMode) {
      setTrialSession((prev) => {
        if (!prev) return prev;
        const nextQuotes = { ...prev.manualQuotes };
        if (priceMinor === null) {
          delete nextQuotes[key];
          notify('已清除试算报价');
        } else {
          nextQuotes[key] = {
            region: prev.region,
            currency: MULTI_REGION_META[prev.region].currency,
            priceMinor,missingIds,
            updatedAt: new Date().toISOString(),
          };
          notify('已应用试算报价');
        }
        return { ...prev, manualQuotes: nextQuotes };
      });
      return;
    }

    setUserState((prev) => {
      const nextQuotes = { ...prev.manualQuotes };
      if (priceMinor === null) {
        delete nextQuotes[key];
        notify('已清除本地报价');
      } else {
        nextQuotes[key] = {
          region: prev.region,
          currency: MULTI_REGION_META[prev.region].currency,
          priceMinor,missingIds,
          updatedAt: new Date().toISOString(),
        };
        notify('已保存本地报价');
      }
      return { ...prev, manualQuotes: nextQuotes };
    });
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <a href="#main-content" className="skip-link">
        跳到主要内容
      </a>

      <NavBar
        currentPath={path}
        region={activeRegion}
        favoritesCount={userState.favorites.length}
        onRegionChange={handleRegionChange}
        onNavigate={navigate}
      />

      <main id="main-content" style={{ flex: 1 }}>
        {path === '/' ? (
          <HomePage
            games={GAMES}
            region={activeRegion}
            recentIds={userState.recent}
            recentItems={userState.recentItems}
            onNavigate={navigate}
            onSelectGame={handleSelectGame}
          />
        ) : path === '/saved/' ? (
          <FavoritesPage
            games={savedCatalog}
            favoriteLimit={favoriteLimit}
            onMore={()=>setFavoriteLimit(x=>x+10)}
            failed={failed}
            onRetry={()=>setRefresh(x=>x+1)}
            region={activeRegion}
            favoriteIds={userState.favorites}
            recentIds={userState.recent}
            recentItems={userState.recentItems}
            savedGames={Object.fromEntries(savedCatalog.map(g=>{
              const state=resolveSelectionWithImportedLibrary(g.appId);
              return [g.appId,{...state,ownedIds:[...new Set([...state.ownedIds,...sharedLicenses(g,userState.games).keys()])]}];
            }))}
            manualQuotes={userState.manualQuotes}
            importedLibrary={userState.importedLibrary}
            onSaveLibrary={handleSaveLibrary}
            onRemoveImportedGame={handleRemoveImportedGame}
            onClearLibrary={handleClearLibrary}
            onRemoveFavorite={(id) =>
              setUserState((p) => ({ ...p, favorites: p.favorites.filter((x) => x !== id) }))
            }
            onRemoveRecent={(id) =>
              setUserState((p) => ({
                ...p,
                recent: p.recent.filter((x) => x !== id),
                recentItems: p.recentItems.filter((it) => it.appId !== id),
              }))
            }
            onClearAll={() => {
              clearAllUserState();
              setTrialSession(null);
              setUserState(defaultUserState());
              notify('已清空全部记录');
            }}
            onNavigate={navigate}
          />
        ) : currentGame ? (
          <GamePage
            key={currentGame.appId}
            game={failed.includes(currentGame.appId)
              ? {...(regional[activeRegion+':'+currentGame.appId]??currentGame), dataTrust:'partial'}
              : regional[activeRegion+':'+currentGame.appId]??currentGame}
            priceRefreshFailed={failed.includes(currentGame.appId)}
            onRefresh={()=>setRefresh(x=>x+1)}
            region={activeRegion}
            selection={currentSelection}
            isTrialMode={isTrialMode}
            isFavorite={userState.favorites.includes(currentGame.appId)}
            manualQuotes={activeManualQuotes}
            importedLibrary={isTrialMode ? null : userState.importedLibrary}
            onSetDlcStatus={isTrialMode ? undefined : handleSetDlcStatus}
            onUpdateSelection={handleUpdateSelection}
            onClearSelection={handleClearSelection}
            onSaveTrial={handleSaveTrial}
            onExitTrial={handleExitTrial}
            onToggleFavorite={handleToggleFavorite}
            onSaveManualQuote={handleSaveManualQuote}
            onNotify={notify}
            onNavigate={navigate}
          />
        ) : currentAppId ? (
          <DynamicGamePage
            key={activeRegion+':'+currentAppId+':'+(launcherId??'')+search}
            share={parseShareParams(search)}
            launcherId={launcherId}
            savedGames={userState.games}
            appId={currentAppId}
            region={activeRegion}
            selection={resolveSelectionWithImportedLibrary(currentAppId)}
            isFavorite={userState.favorites.includes(currentAppId)}
            manualQuotes={userState.manualQuotes}
            importedLibrary={userState.importedLibrary}
            onSetDlcStatus={handleSetDlcStatus}
            onUpdateSelection={(next) =>
              setUserState((prev) => ({
                ...prev,
                games: { ...prev.games, [String(currentAppId)]: next },
              }))
            }
            onClearSelection={() => {
              setUserState((prev) => {
                const nextGames = { ...prev.games };
                delete nextGames[String(currentAppId)];
                return { ...prev, games: nextGames };
              });
              notify('已清除本游戏记录');
            }}
            onToggleFavorite={() =>
              setUserState((prev) => {
                const exists = prev.favorites.includes(currentAppId);
                const favorites = exists
                  ? prev.favorites.filter((id) => id !== currentAppId)
                  : [currentAppId, ...prev.favorites];
                notify(exists ? '已取消收藏' : '已加入收藏');
                return { ...prev, favorites };
              })
            }
            onSaveManualQuote={(offerId, priceMinor,missingIds) => {
              const key = `${activeRegion}:${offerId}`;
              setUserState((prev) => {
                const nextQuotes = { ...prev.manualQuotes };
                if (priceMinor === null) {
                  delete nextQuotes[key];
                  notify('已清除本地报价');
                } else {
                  nextQuotes[key] = {
                    region: prev.region,
                    currency: MULTI_REGION_META[prev.region].currency,
                    priceMinor,missingIds,
                    updatedAt: new Date().toISOString(),
                  };
                  notify('已保存本地报价');
                }
                return { ...prev, manualQuotes: nextQuotes };
              });
            }}
            onNavigate={navigate}
            onNotify={notify}
            onRecordRecent={(id, title, verifiedLauncherId) =>
              setUserState((prev) => ({
                ...prev,
                launchers:verifiedLauncherId?{...prev.launchers,[id]:verifiedLauncherId}:prev.launchers,
                recent: [id, ...prev.recent.filter((x) => x !== id)].slice(0, 10),
                recentItems: [
                  { appId: id, title, visitedAt: new Date().toISOString() },
                  ...prev.recentItems.filter((it) => it.appId !== id),
                ].slice(0, 10),
              }))
            }
          />
        ) : subBundleMatch ? (
          <SubOrBundlePage
            key={activeRegion+path}
            kind={subBundleMatch[1] as 'sub' | 'bundle'}
            id={Number.parseInt(subBundleMatch[2], 10)}
            region={activeRegion}
            onNavigate={navigate}
          />
        ) : (
          <NotFoundPage onNavigate={navigate} />
        )}
      </main>

      <Footer onNavigate={navigate} />

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
