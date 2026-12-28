import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameRecord, ManualQuotesMap, StoreRegion } from '../types/catalog';
import type { OnDemandGamePayload } from '../lib/onDemand';
import {
  mergeDlcBatchIntoGame,
  recordUnresolvedDlcIds,
  type ExtractedDlcInfo,
} from '../lib/steamParser';
import type { SavedGameSelection } from '../lib/storage';
import type { DlcOwnershipStatus, ImportedLibraryState } from '../lib/steamInventory';
import { REGION_CONFIG } from '../solver/recommend';
import { formatDateShort, formatMoney, parseUserPriceToMinor } from '../lib/format';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';
import { SteamImage } from '../components/SteamImage';
import { LauncherPage } from './LauncherPage';
import { GamePage } from './GamePage';
import type { SharePayload } from '../lib/share';

interface DynamicGamePageProps {
  share?: Partial<SharePayload>;
  launcherId?: number;
  savedGames?: Record<string, SavedGameSelection>;
  appId: number;
  region: StoreRegion;
  selection: SavedGameSelection;
  isFavorite: boolean;
  manualQuotes: ManualQuotesMap;
  onUpdateSelection: (next: SavedGameSelection) => void;
  onClearSelection: () => void;
  onToggleFavorite: () => void;
  onSaveManualQuote: (offerId: string, priceMinor: number | null, missingIds?: string[]) => void;
  onNavigate: (path: string) => void;
  onNotify: (msg: string) => void;
  onRecordRecent?: (appId: number, title: string, launcherId?: number) => void;
  importedLibrary?: ImportedLibraryState | null;
  onSetDlcStatus?: (gameAppId: number, entitlementId: string, status: DlcOwnershipStatus) => void;
}

export function DynamicGamePage({
  appId,
  share,
  launcherId,
  savedGames,
  region,
  selection,
  isFavorite,
  manualQuotes,
  onUpdateSelection,
  onClearSelection,
  onToggleFavorite,
  onSaveManualQuote,
  onNavigate,
  onNotify,
  onRecordRecent,
  importedLibrary: localLibrary,
  onSetDlcStatus: updateLocalLibrary,
}: DynamicGamePageProps) {
  const [trial, setTrial] = useState<SavedGameSelection | null>(null);
  const [trialQuotes, setTrialQuotes] = useState<ManualQuotesMap>({});
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<OnDemandGamePayload | null>(null);
  const [dynamicGame, setDynamicGame] = useState<GameRecord | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [manualInput, setManualInput] = useState('');
  const [manualMinor, setManualMinor] = useState<number | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchFailed, setBatchFailed] = useState(false);
  const [batchRetryKey, setBatchRetryKey] = useState(0);
  const activeKeyRef = useRef('');

  const regionMeta = REGION_CONFIG[region];

  useEffect(() => {
    let cancelled = false;
    activeKeyRef.current = `${appId}:${region}:${retryCount}`;
    setLoading(true);
    setErrorText(null);
    setPayload(null);
    setDynamicGame(null);
    setManualMinor(null);
    setBatchLoading(false);
    setBatchFailed(false);

    const controller = new AbortController();
    const requested = launcherId ?? appId;
    fetch(`/api/games/${requested}?region=${region}`, {
      cache: retryCount ? 'reload' : 'default',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
    })
      .then(async (res) => {
        const json = (await res.json()) as {
          mode?: string;
          payload?: OnDemandGamePayload;
          game?: GameRecord;
          message?: string;
        };
        if (cancelled) return;
        if (
          json.payload?.appid === requested &&
          json.payload.region === region &&
          json.payload.currency === regionMeta.currency
        ) {
          if (launcherId) {
            const selected =
              json.game?.appId === launcherId
                ? json.game.storeScope?.titles?.find(
                    (t) => t.appId === appId && t.storeScope?.launcherId === launcherId,
                  )
                : undefined;
            if (selected && json.payload.status === 'ok') {
              setPayload({ ...json.payload, appid: appId, title: selected.nameZh, storeUrl: selected.storeUrl });
              setDynamicGame(selected);
            } else setErrorText('未能从启动器核实这部作品，请返回重新选择，或按作品编号直接查询。');
            return;
          }
          setPayload(json.payload);
          if (json.game?.appId === appId && json.payload.status === 'ok') {
            setDynamicGame(json.game);
          }
        } else {
          setErrorText(json.message || '暂无法获取该游戏信息。');
        }
      })
      .catch(() => {
        if (!cancelled) setErrorText('网络或服务暂不可用，请稍后重试。');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [appId, launcherId, region, retryCount, regionMeta.currency]);

  // Sequential batch loader for deferred DLC IDs (avoids leaving items as "DLC 123456")
  const deferredCount = dynamicGame?.deferredDlcIds?.length ?? 0;
  const unresolvedCount = dynamicGame?.unresolvedDlcIds?.length ?? 0;
  const totalDlcCount = dynamicGame?.totalDlcCount ?? 0;
  const loadedDlcCount = Math.max(0, totalDlcCount - deferredCount - unresolvedCount);

  useEffect(() => {
    if (!dynamicGame || !dynamicGame.deferredDlcIds || dynamicGame.deferredDlcIds.length === 0) {
      setBatchLoading(false);
      return;
    }
    if (batchFailed) return;

    let cancelled = false;
    const myKey = activeKeyRef.current;
    const controller = new AbortController();
    const runBatches = async () => {
      setBatchLoading(true);
      let currentGame = dynamicGame;
      let remaining = [...(currentGame.deferredDlcIds ?? [])];

      while (remaining.length > 0 && !cancelled && activeKeyRef.current === myKey) {
        const chunk = remaining.slice(0, 6);
        try {
          const res = await fetch(`/api/games/${appId}/dlcs?region=${region}&ids=${chunk.join(',')}`, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as { appId: number; region: StoreRegion; dlcs?: ExtractedDlcInfo[] };
          if (json.appId !== appId || json.region !== region) throw new Error('DLC scope mismatch');
          if (cancelled || activeKeyRef.current !== myKey) return;

          const returnedList = Array.isArray(json.dlcs) ? json.dlcs.filter((d) => chunk.includes(d.appid)) : [];
          if (!returnedList.length) throw new Error('DLC batch unavailable');
          const returnedIds = new Set(returnedList.map((d) => d.appid));
          const unreturnedIds = chunk.filter((id) => !returnedIds.has(id));
          let nextGame = mergeDlcBatchIntoGame(currentGame, returnedList, region);
          // Do NOT silently drop unreturned IDs as loaded; move them to unresolvedDlcIds
          // so we stop auto-retrying in a loop while keeping dataTrust 'partial' and allowing manual retry.
          if (unreturnedIds.length > 0) {
            nextGame = recordUnresolvedDlcIds(nextGame, unreturnedIds, region);
          }
          remaining = [...(nextGame.deferredDlcIds ?? [])];
          currentGame = nextGame;
          setDynamicGame(currentGame);
        } catch {
          if (!cancelled && activeKeyRef.current === myKey) {
            currentGame = recordUnresolvedDlcIds(currentGame, chunk, region, true);
            setDynamicGame(currentGame);
            setBatchFailed(true);
            setBatchLoading(false);
          }
          return;
        }
      }

      if (!cancelled && activeKeyRef.current === myKey) {
        setBatchLoading(false);
      }
    };

    void runBatches();
    return () => {
      controller.abort();
      cancelled = true;
    };
    // Only kick off when the initial dynamicGame is ready or user retries a failed/unresolved batch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dynamicGame?.appId, dynamicGame?.catalogVerifiedAt, region, batchRetryKey, batchFailed]);

  const handleRetryBatch = useCallback(() => {
    setDynamicGame((prev) => {
      if (!prev || prev.appId !== appId) return prev;
      const toRetry = [...new Set([...(prev.deferredDlcIds ?? []), ...(prev.unresolvedDlcIds ?? [])])];
      if (toRetry.length === 0) return prev;
      return {
        ...prev,
        deferredDlcIds: toRetry,
        unresolvedDlcIds: [],
      };
    });
    setBatchFailed(false);
    setBatchRetryKey((k) => k + 1);
  }, [appId]);

  const recordedRef = useRef<number | null>(null);
  useEffect(() => {
    const title = dynamicGame?.nameZh || payload?.title;
    if (title && payload?.status === 'ok' && recordedRef.current !== appId && onRecordRecent) {
      recordedRef.current = appId;
      onRecordRecent(appId, title, dynamicGame?.storeScope?.launcherId);
    }
  }, [
    dynamicGame?.nameZh,
    dynamicGame?.storeScope?.launcherId,
    payload?.title,
    payload?.status,
    appId,
    onRecordRecent,
  ]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      const title = dynamicGame?.nameZh || payload?.title;
      document.title = title ? `${title} · 实时解析 · TheWYJ` : `AppID ${appId} · 按需查询 · TheWYJ`;
    }
  }, [dynamicGame?.nameZh, payload?.title, appId]);

  // Unified V1.3 experience: render full exact-solver GamePage for valid dynamically parsed games!
  if (!loading && dynamicGame && payload?.status === 'ok') {
    if (dynamicGame.storeScope?.titles)
      return (
        <LauncherPage
          game={dynamicGame}
          region={region}
          onNavigate={onNavigate}
          onRefresh={() => setRetryCount((c) => c + 1)}
        />
      );
    // Never persist incoming share data without explicit consent. Validate
    // all referenced grants against the returned work in the active market.
    const shared = !!share?.goal;
    const importedLibrary = shared ? undefined : localLibrary;
    const onSetDlcStatus = shared ? undefined : updateLocalLibrary;
    const allowed = new Set(
      dynamicGame.entitlements.filter((e) => !e.isPlayableComponent && !e.isUnlisted).map((e) => e.id),
    );
    const safeValues = (ids: string[] | undefined) => [...new Set((ids ?? []).filter((k) => allowed.has(k)))];
    const custom = safeValues(share?.target);
    const preview = trial ?? {
      goal: share?.goal === 'custom' && !custom.length ? 'story' : (share?.goal ?? 'story'),
      customTargetIds: custom,
      ownedIds: safeValues(share?.owned),
      updatedAt: dynamicGame.catalogVerifiedAt,
    };
    const returnToGame = () => onNavigate('/game/' + appId + '/' + (launcherId ? '?launcher=' + launcherId : ''));
    const dlcBatchStatus =
      totalDlcCount > 0 && (deferredCount > 0 || unresolvedCount > 0 || batchFailed)
        ? {
            loaded: loadedDlcCount,
            total: totalDlcCount,
            unresolved: unresolvedCount,
            loading: batchLoading,
            failed: batchFailed,
            onRetry: handleRetryBatch,
          }
        : undefined;

    return (
      <GamePage
        game={dynamicGame}
        savedGames={shared ? undefined : savedGames}
        isTrialMode={shared}
        onExitTrial={shared ? returnToGame : undefined}
        onSaveTrial={
          shared
            ? () => {
                onUpdateSelection(preview);
                returnToGame();
                onNotify('已保存当前的已购清单与目标');
              }
            : undefined
        }
        onRefresh={() => setRetryCount((c) => c + 1)}
        region={region}
        selection={shared ? preview : selection}
        isFavorite={isFavorite}
        manualQuotes={shared ? trialQuotes : manualQuotes}
        onUpdateSelection={shared ? setTrial : onUpdateSelection}
        onClearSelection={
          shared
            ? () => {
                setTrial(null);
                setTrialQuotes({});
              }
            : onClearSelection
        }
        onToggleFavorite={onToggleFavorite}
        onSaveManualQuote={
          shared
            ? (key, value, missingIds) =>
                setTrialQuotes((prev) => {
                  const next = { ...prev };
                  if (value === null) delete next[region + ':' + key];
                  else
                    next[region + ':' + key] = {
                      region,
                      currency: regionMeta.currency,
                      priceMinor: value,
                      missingIds,
                      updatedAt: new Date().toISOString(),
                    };
                  return next;
                })
            : onSaveManualQuote
        }
        onNotify={onNotify}
        onNavigate={onNavigate}
        dlcBatchStatus={dlcBatchStatus}
        dynamicCacheLabel={payload.cache === 'hit' ? '已复用缓存' : '实时解析'}
        importedLibrary={importedLibrary}
        onSetDlcStatus={onSetDlcStatus}
      />
    );
  }

  const safeStoreUrl =
    payload && isSafeSteamStoreUrl(payload.storeUrl)
      ? payload.storeUrl
      : `https://store.steampowered.com/app/${appId}/?l=schinese`;

  const applyManual = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseUserPriceToMinor(manualInput);
    if (parsed === null) {
      onNotify('请输入有效金额');
      return;
    }
    setManualMinor(parsed);
    onNotify('已按手动报价展示');
  };

  return (
    <>
      <section className="band-dark game-hero-band" aria-labelledby="dyn-title">
        <div className="container">
          <div className="game-topbar">
            <a
              href="/"
              className="caption-md"
              style={{
                color: 'var(--color-link-dark)',
                minHeight: '44px',
                display: 'inline-flex',
                alignItems: 'center',
              }}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
            >
              ← 返回搜索
            </a>
            <span className="tag tag-soft">{payload?.cache === 'hit' ? '已复用缓存' : '按需实时查询'}</span>
          </div>

          {loading ? (
            <div style={{ paddingBlock: '48px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h1 id="dyn-title" className="display-lg">
                正在解析 AppID {appId}…
              </h1>
              <p className="caption-md body-mute-dark" style={{ margin: 0 }}>
                正在核对 {regionMeta.label} 的在售版本和价格。
              </p>
            </div>
          ) : errorText ||
            !payload ||
            ['not_found', 'rate_limited', 'upstream_error', 'disabled'].includes(payload.status) ? (
            <div
              style={{
                paddingBlock: '32px',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
                maxWidth: '640px',
              }}
            >
              <span className="tag tag-warn" style={{ width: 'fit-content' }}>
                {payload?.status === 'not_found'
                  ? '本区暂未查到'
                  : payload?.status === 'rate_limited'
                    ? '请求较多，请稍后重试'
                    : payload?.status === 'disabled'
                      ? '实时查询未开启'
                      : '暂时无法连接商店'}
              </span>
              <h1 id="dyn-title" className="display-lg">
                AppID {appId}
              </h1>
              <p className="body-md body-mute-dark" style={{ margin: 0 }}>
                {errorText || payload?.message || '无法确认该商品信息。'}
                {launcherId && (
                  <button
                    type="button"
                    className="catalog-link"
                    onClick={() => onNavigate('/game/' + appId + '/?launcher=0')}
                  >
                    直接查询作品
                  </button>
                )}
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                <button type="button" className="btn btn-primary" onClick={() => setRetryCount((c) => c + 1)}>
                  重试查询
                </button>
                <a href={safeStoreUrl} target="_blank" rel="noopener noreferrer" className="btn btn-commerce">
                  前往 Steam 商店核实
                </a>
              </div>
            </div>
          ) : (
            <div className="game-hero-grid">
              <div className="game-hero-controls">
                <div>
                  <h1 id="dyn-title" className="display-lg game-hero-title">
                    {payload.title}
                  </h1>
                  <div className="summary-bar" style={{ marginTop: '8px' }}>
                    <span className="tag tag-blue">{regionMeta.label}</span>
                    <span>AppID {payload.appid}</span>
                    <span>
                      {payload.type === 'dlc' ? 'DLC 扩展' : payload.type === 'game' ? '游戏本体' : payload.type}
                    </span>
                    {payload.releaseDate && <span>{payload.releaseDate}</span>}
                  </div>
                </div>

                {payload.shortDescription && (
                  <p className="caption-md body-mute-dark" style={{ margin: 0, maxWidth: '540px' }}>
                    {payload.shortDescription}
                  </p>
                )}

                {payload.headerImage && (
                  <div className="hero-visual game-hero-thumb">
                    <div className="hero-visual-media">
                      <SteamImage
                        src={payload.headerImage}
                        alt={`${payload.title} Steam 头图`}
                        appId={payload.appid}
                        fallbackTitle={payload.title || String(payload.appid)}
                        priority
                      />
                    </div>
                  </div>
                )}
              </div>

              <aside className="primary-verdict-card" aria-label="公开参考价与核验入口">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span className="tag tag-blue">{payload.status === 'dlc' ? 'DLC 条目' : '公开参考价'}</span>
                  <span className="caption-sm" style={{ color: 'var(--color-mute-dark)' }}>
                    {formatDateShort(new Date(payload.observedAt).toISOString())}
                    {payload.cache === 'hit' ? ' · 缓存命中' : ''}
                  </span>
                </div>

                <div className="verdict-price-row">
                  <span className="verdict-total price-num">
                    {manualMinor !== null
                      ? formatMoney(manualMinor, regionMeta.currency)
                      : payload.isFree
                        ? '免费'
                        : payload.samplePrice
                          ? formatMoney(payload.samplePrice.priceMinor, payload.samplePrice.currency)
                          : '待核价'}
                  </span>
                </div>

                <p className="caption-sm" style={{ margin: 0, color: 'var(--color-body-dark)' }}>
                  {payload.status === 'dlc'
                    ? '这是一个 DLC 扩展条目，请前往所属游戏本体页比较版本与套装。'
                    : '该条目非独立游戏本体，仅供参考。'}
                </p>

                <div className="verdict-actions">
                  <a href={safeStoreUrl} target="_blank" rel="noopener noreferrer" className="btn btn-commerce">
                    去 Steam 商店查看
                  </a>
                  {payload.status === 'dlc' && payload.parentAppId && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onNavigate(`/game/${payload.parentAppId}/`)}
                    >
                      查看所属游戏本体
                    </button>
                  )}
                </div>
              </aside>
            </div>
          )}
        </div>
      </section>

      {payload && (payload.status === 'dlc' || payload.status === 'not_game') && (
        <section className="band-light" style={{ paddingBlock: '48px' }}>
          <div className="container" style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
            <div className="product-card" style={{ maxWidth: '520px' }}>
              <h2 className="heading-lg" style={{ marginBottom: '8px' }}>
                临时填入结算页报价（仅本次查看）
              </h2>
              <form onSubmit={applyManual} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  inputMode="decimal"
                  className="text-input price-num"
                  placeholder={`输入 ${regionMeta.currency} 价格，例如 43.20`}
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  style={{ flex: '1 1 200px' }}
                />
                <button type="submit" className="btn btn-primary btn-compact">
                  应用
                </button>
              </form>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
