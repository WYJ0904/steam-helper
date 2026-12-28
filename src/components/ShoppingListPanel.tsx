import { useMemo, useState } from 'react';
import type { GameRecord, GoalId, ManualQuotesMap, StoreRegion } from '../types/catalog';
import { getGoalTargetIds, REGION_CONFIG } from '../solver/recommend';
import { solveShoppingCart, type CartMode } from '../solver/cart';
import { formatMoney } from '../lib/format';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';
import type { SavedGameSelection } from '../lib/storage';

interface ShoppingListPanelProps {
  games: GameRecord[];
  region: StoreRegion;
  savedGames: Record<string, SavedGameSelection>;
  manualQuotes: ManualQuotesMap;
  onNavigate: (path: string) => void;
}

const GOAL_LABEL: Record<GoalId, string> = {
  story: '完整剧情',
  playable: '全部可玩',
  all_dlc: '全部可购内容',
  custom: '自选内容',
};

export function ShoppingListPanel({
  games,
  region,
  savedGames,
  manualQuotes,
  onNavigate,
}: ShoppingListPanelProps) {
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    games.slice(0, 2).map((g) => g.appId),
  );
  const [mode, setMode] = useState<CartMode>('budget');
  const [goalOverrides, setGoalOverrides] = useState<Record<number, GoalId>>({});

  const toggleGame = (appId: number) => {
    setSelectedIds((prev) =>
      prev.includes(appId) ? prev.filter((id) => id !== appId) : [...prev, appId],
    );
  };

  const report = useMemo(() => {
    const entries = selectedIds
      .map((appId) => games.find((g) => g.appId === appId))
      .filter((g): g is GameRecord => Boolean(g))
      .map((game) => {
        const saved = savedGames[String(game.appId)];
        const goal = goalOverrides[game.appId] ?? saved?.goal ?? 'story';
        const directOwnedIds = saved?.ownedIds ?? [];
        const targetIds = getGoalTargetIds(game, goal, saved?.customTargetIds ?? []);
        return { game, directOwnedIds, targetIds };
      });
    return solveShoppingCart(entries, region, mode, manualQuotes);
  }, [selectedIds, games, savedGames, goalOverrides, region, mode, manualQuotes]);

  const gameNameById = useMemo(
    () => new Map(games.map((g) => [g.appId, g.nameZh])),
    [games],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div>
          <h2 className="display-md" style={{ marginBottom: '6px' }}>
            多游戏购物清单
          </h2>
          <p className="caption-md" style={{ color: 'var(--color-body-light)', margin: 0 }}>
            同时选择多款游戏及目标范围，自动识别跨作品合集、避免重复购买，并区分确定价与结算时确认价。
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }} role="group" aria-label="计算优先级">
          <button
            type="button"
            className={`filter-pill${mode === 'budget' ? ' is-active' : ''}`}
            aria-pressed={mode === 'budget'}
            onClick={() => setMode('budget')}
          >
            预算优先
          </button>
          <button
            type="button"
            className={`filter-pill${mode === 'complete_content' ? ' is-active' : ''}`}
            aria-pressed={mode === 'complete_content'}
            onClick={() => setMode('complete_content')}
          >
            完整内容优先
          </button>
        </div>
      </div>

      <div className="product-card" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
          勾选要合并计算的游戏（当前区服：{REGION_CONFIG[region].label} · 复用你各游戏页已保存的「已拥有」状态）
        </div>
        <div className="check-list">
          {games.map((g) => {
            const checked = selectedIds.includes(g.appId);
            const goal = goalOverrides[g.appId] ?? savedGames[String(g.appId)]?.goal ?? 'story';
            const ownedCount = savedGames[String(g.appId)]?.ownedIds.length ?? 0;
            return (
              <div key={g.appId} className="check-row" style={{ flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 240px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleGame(g.appId)}
                  />
                  <span className="check-row-body">
                    <span className="check-row-title">{g.nameZh}</span>
                    <span className="check-row-sub">
                      已购 {ownedCount} 项 · 当前目标：{GOAL_LABEL[goal]}
                    </span>
                  </span>
                </label>
                {checked && (
                  <select
                    className="text-input"
                    aria-label={`${g.nameZh} 目标`}
                    style={{ height: '40px', padding: '4px 12px', fontSize: '14px', width: 'auto' }}
                    value={goal}
                    onChange={(e) =>
                      setGoalOverrides((prev) => ({ ...prev, [g.appId]: e.target.value as GoalId }))
                    }
                  >
                    <option value="story">完整剧情</option>
                    <option value="playable">全部可玩</option>
                    <option value="all_dlc">全部可购内容</option>
                    <option value="custom">自选内容</option>
                  </select>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {selectedIds.length === 0 ? (
        <div className="notice-bar">请至少勾选 1 款游戏以计算补全成本。</div>
      ) : (
        <div className="product-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', alignItems: 'baseline' }}>
            <div>
              <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                {report.checkoutOnlyLines.length?'预计合计':'合计'}（{report.currency}）
              </div>
              <div className="display-md price-num">
                {report.unpricedTargetIds.length?'暂无法合计':formatMoney(report.combinedTotalMinor, report.currency)}
              </div>
            </div>

            {!!report.checkoutOnlyLines.length && report.confirmedTotalMinor>0 && (
              <div className="caption-md">其中确定价格小计 {formatMoney(report.confirmedTotalMinor,report.currency)}</div>
            )}
            {report.checkoutEstimatedMinor > 0 && (
              <div>
                <div className="caption-sm" style={{ color: 'var(--color-warning)' }}>
                  其中待结算确认
                </div>
                <div className="heading-xl price-num">
                  {formatMoney(report.checkoutEstimatedMinor, report.currency)}
                </div>
              </div>
            )}

            {report.manualTotalMinor > 0 && (
              <div>
                <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                  本机手填报价
                </div>
                <div className="heading-xl price-num">
                  {formatMoney(report.manualTotalMinor, report.currency)}
                </div>
              </div>
            )}

            {report.savedByCrossGameMinor > 0 && (
              <div>
                <div className="caption-sm" style={{ color: 'var(--color-primary-pressed)' }}>
                  跨作合集较单买节省
                </div>
                <div className="heading-xl price-num" style={{ color: 'var(--color-primary-pressed)' }}>
                  {formatMoney(report.savedByCrossGameMinor, report.currency)}
                </div>
              </div>
            )}
          </div>

          {games.some(g=>selectedIds.includes(g.appId) && g.dataTrust==='partial') && (
            <div className="notice-bar notice-warn">部分游戏的内容或价格尚未核实，仅按已知项目估算。</div>
          )}
          {report.notes.map((n, i) => (
            <div
              key={i}
              className={`notice-bar caption-sm${report.unpricedTargetIds.length > 0 || report.usedFallbackFromComplete ? ' notice-warn' : ''}`}
            >
              {n}
            </div>
          ))}

          {report.lines.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table className="compare-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th scope="col">建议购买商品</th>
                    <th scope="col">覆盖游戏</th>
                    <th scope="col">价格性质</th>
                    <th scope="col">金额</th>
                    <th scope="col">商店</th>
                  </tr>
                </thead>
                <tbody>
                  {report.lines.map((line) => (
                    <tr key={line.offerId}>
                      <td>
                        <strong>{line.nameZh}</strong>
                        {line.isCrossGameSaving && (
                          <span className="tag tag-soft" style={{ marginLeft: '6px' }}>
                            跨作合集去重
                          </span>
                        )}
                      </td>
                      <td className="caption-sm">
                        {line.coveredGameAppIds
                          .map((id) => gameNameById.get(id) ?? `AppID ${id}`)
                          .join('、') || '—'}
                      </td>
                      <td className="caption-sm">
                        {line.isFreeClaim
                          ? '免费领取'
                          : line.priceCertainty === 'confirmed'
                            ? '确定价格'
                            : line.priceCertainty === 'manual'
                              ? '手动报价'
                              : '结算时确认'}
                      </td>
                      <td className="price-num">
                        {formatMoney(line.priceMinor, line.currency)}
                      </td>
                      <td>
                        {isSafeSteamStoreUrl(line.storeUrl) ? (
                          <a
                            href={line.storeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-commerce btn-compact"
                          >
                            Steam
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-secondary-light btn-compact"
                            onClick={() => onNavigate(`/game/${line.coveredGameAppIds[0]}/`)}
                          >
                            详情
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
