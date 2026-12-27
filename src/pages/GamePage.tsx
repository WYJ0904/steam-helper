import { useMemo, useState } from 'react';
import type { GameRecord, GoalId, ManualQuotesMap, StoreRegion } from '../types/catalog';
import {
  buildRecommendation,
  getCategoryLabel,
  getGoalTargetIds,
  REGION_CONFIG,
} from '../solver/recommend';
import { getShortParentLabel, resolveEffectiveOwned } from '../solver/ownership';
import { formatDateShort, formatMoney } from '../lib/format';
import { MULTI_REGION_META, REGION_COMPLIANCE_NOTICE, toReferenceCnyMinor } from '../lib/regions';
import { buildShareUrl } from '../lib/share';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';
import { getEditionTierLabel } from '../lib/steamParser';
import {
  getDlcStatusKey,
  summarizeDlcConfirmation,
  type DlcOwnershipStatus,
  type ImportedLibraryState,
} from '../lib/steamInventory';
import type { SavedGameSelection } from '../lib/storage';
import { PlanCard } from '../components/PlanCard';
import { ComparisonTable } from '../components/ComparisonTable';
import { PriceHistorySection } from '../components/PriceHistorySection';
import { ManualQuoteModal } from '../components/ManualQuoteModal';
import { SteamImage } from '../components/SteamImage';

export interface DlcBatchStatus {
  loaded: number;
  total: number;
  unresolved?: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}

interface GamePageProps {
  game: GameRecord;
  region: StoreRegion;
  selection: SavedGameSelection;
  isTrialMode?: boolean;
  isFavorite: boolean;
  manualQuotes: ManualQuotesMap;
  onUpdateSelection: (next: SavedGameSelection) => void;
  onClearSelection: () => void;
  onSaveTrial?: () => void;
  onExitTrial?: () => void;
  onToggleFavorite: () => void;
  onSaveManualQuote: (offerId: string, priceMinor: number | null) => void;
  onNotify: (msg: string) => void;
  onNavigate: (path: string) => void;
  dlcBatchStatus?: DlcBatchStatus;
  dynamicCacheLabel?: string;
  importedLibrary?: ImportedLibraryState | null;
  onSetDlcStatus?: (gameAppId: number, entitlementId: string, status: DlcOwnershipStatus) => void;
}

const GOAL_META: { id: GoalId; label: string; desc: string }[] = [
  { id: 'story', label: '完整剧情', desc: '仅含本体与剧情扩展，不强推服装、原声或消耗券。' },
  { id: 'playable', label: '全部可玩内容', desc: '含本体、剧情、玩法/武器/地图及季票内容；不含纯外观、原声和消耗券。' },
  { id: 'all_dlc', label: '全部已收录', desc: '补齐当前目录内全部可售内容（含外观、原声与示例消耗品）。' },
  { id: 'custom', label: '自选内容', desc: '按下方勾选的条目精确计算补齐方案。' },
];

export function GamePage({
  game,
  region,
  selection,
  isTrialMode = false,
  isFavorite,
  manualQuotes,
  onUpdateSelection,
  onClearSelection,
  onSaveTrial,
  onExitTrial,
  onToggleFavorite,
  onSaveManualQuote,
  onNotify,
  onNavigate,
  dlcBatchStatus,
  dynamicCacheLabel,
  importedLibrary,
  onSetDlcStatus,
}: GamePageProps) {
  const [includeOwnedInShare, setIncludeOwnedInShare] = useState(false);
  const [manualOfferId, setManualOfferId] = useState<string | null>(null);

  const regionMeta = REGION_CONFIG[region];
  const ownership = useMemo(
    () => resolveEffectiveOwned(game, selection.ownedIds),
    [game, selection.ownedIds],
  );
  const directOwnedSet = useMemo(() => new Set(ownership.directIds), [ownership.directIds]);
  const editionPresets = useMemo(
    () => game.offers.filter((o) => o.isEditionPreset && o.editionTier !== 'demo'),
    [game],
  );
  const selectableEntitlements = useMemo(
    () => game.entitlements.filter((e) => !e.isCrossGame),
    [game],
  );
  const crossGameEntitlements = useMemo(
    () => game.entitlements.filter((e) => e.isCrossGame),
    [game],
  );

  const targetIds = useMemo(
    () => getGoalTargetIds(game, selection.goal, selection.customTargetIds),
    [game, selection.goal, selection.customTargetIds],
  );

  const dlcConfirmSummary = useMemo(
    () => summarizeDlcConfirmation(game, importedLibrary, selection.ownedIds),
    [game, importedLibrary, selection.ownedIds],
  );

  const report = useMemo(
    () =>
      buildRecommendation(game, region, selection.ownedIds, targetIds, manualQuotes, Date.now(), {
        unknownOwnedIds: dlcConfirmSummary.unknownIds,
      }),
    [game, region, selection.ownedIds, targetIds, manualQuotes, dlcConfirmSummary.unknownIds],
  );

  const entById = useMemo(
    () => new Map(game.entitlements.map((e) => [e.id, e])),
    [game],
  );

  const baseShortPresetLabel = (offerName: string, tier?: string): string => {
    if (tier === 'partial') {
      return `有 ${offerName.replace(/（.*）/, '').replace(game.nameZh, '').trim() || '部分章节'}（部分章节）`;
    }
    if (/super\s*deluxe/i.test(offerName) || offerName.includes('超级豪华')) return '有超级豪华版';
    if (offerName.includes('标准版') || /standard/i.test(offerName)) return '有标准版';
    if (offerName.includes('黄金版') || /\bgold\b/i.test(offerName)) return '有黄金版';
    if (offerName.includes('终极版') || /\bultimate\b/i.test(offerName)) return '有终极版';
    if (offerName.includes('豪华') || /deluxe/i.test(offerName)) return '有豪华版';
    if (offerName.includes('决定版') || /definitive/i.test(offerName)) return '有决定版';
    if (offerName.includes('完全版') || offerName.includes('年度版') || /\bcomplete\b|goty/i.test(offerName)) return '有完全版';
    if (offerName.includes('本体') || tier === 'base') return '有完整本体';
    return `有${offerName.replace(/（.*）/, '')}`;
  };

  // Guarantee every single preset button has a unique, unambiguous label!
  const presetLabelMap = useMemo(() => {
    const counts = new Map<string, number>();
    const raw = editionPresets.map((p) => ({
      id: p.id,
      base: baseShortPresetLabel(p.nameZh, p.editionTier),
      nameZh: p.nameZh,
    }));
    for (const r of raw) counts.set(r.base, (counts.get(r.base) ?? 0) + 1);
    const out = new Map<string, string>();
    for (const r of raw) {
      if ((counts.get(r.base) ?? 0) > 1) {
        out.set(r.id, `${r.base}（${r.id}）`);
      } else {
        out.set(r.id, r.base);
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editionPresets, game.nameZh]);

  const shortPresetLabel = (offerId: string, offerName: string, tier?: string): string =>
    presetLabelMap.get(offerId) ?? baseShortPresetLabel(offerName, tier);

  const applyPreset = (offerId: string | null) => {
    if (!offerId) {
      onUpdateSelection({
        ...selection,
        ownedIds: [],
        presetEditionId: undefined,
        updatedAt: new Date().toISOString(),
      });
      onNotify(isTrialMode ? '试算已设未购买' : '已切换为未购买');
      return;
    }
    const preset = game.offers.find((o) => o.id === offerId);
    if (!preset) return;
    const grants = [...new Set(preset.grants.map((g) => g.entitlementId))];
    onUpdateSelection({
      ...selection,
      ownedIds: grants,
      presetEditionId: preset.id,
      updatedAt: new Date().toISOString(),
    });
    const label = shortPresetLabel(preset.id, preset.nameZh, preset.editionTier).replace(/^有\s*/, '');
    onNotify(isTrialMode ? `试算已套用${label}` : `已套用${label}`);
  };

  const toggleOwned = (entId: string) => {
    const next = new Set(selection.ownedIds);
    if (next.has(entId)) next.delete(entId);
    else next.add(entId);
    onUpdateSelection({
      ...selection,
      ownedIds: [...next],
      presetEditionId: undefined,
      updatedAt: new Date().toISOString(),
    });
  };

  const setGoal = (goal: GoalId) => {
    const nextCustom =
      goal === 'custom' && selection.customTargetIds.length === 0
        ? getGoalTargetIds(game, 'story', [])
        : selection.customTargetIds;
    onUpdateSelection({
      ...selection,
      goal,
      customTargetIds: nextCustom,
      updatedAt: new Date().toISOString(),
    });
  };

  const toggleCustomTarget = (entId: string) => {
    const next = new Set(selection.customTargetIds);
    if (next.has(entId)) next.delete(entId);
    else next.add(entId);
    onUpdateSelection({
      ...selection,
      goal: 'custom',
      customTargetIds: [...next],
      updatedAt: new Date().toISOString(),
    });
  };

  const handleCopyShare = async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://steam.thewyj.uk';
    const url = buildShareUrl(origin, game.appId, region, selection.goal, {
      includeOwned: includeOwnedInShare,
      ownedIds: selection.ownedIds,
      customTargetIds: selection.customTargetIds,
    });
    try {
      await navigator.clipboard.writeText(url);
      onNotify(
        includeOwnedInShare
          ? '已复制含已购链接'
          : '已复制分享链接',
      );
    } catch {
      onNotify('复制失败，请手动复制地址栏链接');
    }
  };

  const isPartialTrust =
    game.dataTrust === 'partial' || Boolean(game.unknownContents && game.unknownContents.length > 0);
  const currentGoalMeta = GOAL_META.find((g) => g.id === selection.goal) ?? GOAL_META[0];
  const primary = report.primary;
  const primaryAlt = report.alternatives[0];
  const isIncompleteView = isPartialTrust || report.hasIncompleteCoverage;
  const multiRegionMeta = MULTI_REGION_META[region];
  const refCny =
    primary && !report.onlyFreeMissing && !report.alreadySatisfied
      ? toReferenceCnyMinor(primary.totalMinor, primary.currency)
      : null;

  const isMultiStep = Boolean(primary && primary.offers.length > 1);
  const singlePrimaryOffer = primary && primary.offers.length === 1 ? primary.offers[0] : null;
  const singleSafeUrl =
    singlePrimaryOffer && isSafeSteamStoreUrl(singlePrimaryOffer.offer.storeUrl)
      ? singlePrimaryOffer.offer.storeUrl
      : game.storeUrl;

  const manualOffer = manualOfferId
    ? game.offers.find((o) => o.id === manualOfferId) ?? null
    : null;

  const heroStepLabel = !primary
    ? '价格未知'
    : report.alreadySatisfied
      ? '无需再买'
      : report.onlyFreeMissing
        ? primary.summary
        : primary.freeOffers.length > 0
          ? `购买 ${primary.paidOffers.length} 项，免费领取 ${primary.freeOffers.length} 项`
          : primary.paidOffers.length === 1
            ? '购买 1 项'
            : `购买 ${primary.paidOffers.length} 项`;

  return (
    <>
      {/* Band 1: Dark above-the-fold — Controls FIRST so 390×844 switches & sees verdict instantly */}
      <section className="band-dark game-hero-band" aria-labelledby="game-title">
        <div className="container">
          <div className="game-topbar">
            <a
              href="/"
              className="caption-md"
              style={{ color: 'var(--color-link-dark)', minHeight: '44px', display: 'inline-flex', alignItems: 'center' }}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
            >
              ← 返回
            </a>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary-dark btn-compact"
                aria-pressed={isFavorite}
                onClick={onToggleFavorite}
              >
                {isFavorite ? '★ 已收藏' : '☆ 收藏'}
              </button>
              <button
                type="button"
                className="btn btn-secondary-dark btn-compact"
                onClick={handleCopyShare}
              >
                分享链接
              </button>
            </div>
          </div>

          {isTrialMode && (
            <div className="notice-bar trial-banner" role="status">
              <span className="caption-sm">当前为试算模式，不会改动你已保存的记录。</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {onSaveTrial && (
                  <button type="button" className="btn btn-primary btn-compact" onClick={onSaveTrial}>
                    保存为我的记录
                  </button>
                )}
                {onExitTrial && (
                  <button type="button" className="btn btn-secondary-dark btn-compact" onClick={onExitTrial}>
                    退出试算
                  </button>
                )}
              </div>
            </div>
          )}

          {game.catalogMode === 'dynamic' && (
            <div
              className={`notice-bar trial-banner${isPartialTrust ? ' notice-warn' : ''}`}
              role="status"
              style={{ marginBottom: '12px' }}
            >
              <span className="caption-sm">
                {isPartialTrust
                  ? '数据不完整 · 含未知权益'
                  : game.dataTrust === 'estimated'
                    ? '实时解析 · 含估算价'
                    : '实时解析 · 仅供参考'}
                （{dynamicCacheLabel || '实时解析'}）
                {game.hasDemo ? ' · 已排除免费试玩版' : ''}
                {dlcBatchStatus
                  ? dlcBatchStatus.failed
                    ? ` · DLC 补全中断（已加载 ${dlcBatchStatus.loaded}/${dlcBatchStatus.total}${dlcBatchStatus.unresolved ? `，未返回/失败 ${dlcBatchStatus.unresolved}` : ''}）`
                    : !dlcBatchStatus.loading && (dlcBatchStatus.unresolved ?? 0) > 0
                      ? ` · 部分 DLC 未返回详情（已加载 ${dlcBatchStatus.loaded}/${dlcBatchStatus.total}，未返回 ${dlcBatchStatus.unresolved}）`
                      : ` · 正在补全 DLC ${dlcBatchStatus.loaded}/${dlcBatchStatus.total}…`
                  : ''}
                {!dlcBatchStatus && !game.unresolvedDlcIds?.length && game.totalDlcCount && game.totalDlcCount > 0
                  ? ` · 已加载全部 ${game.totalDlcCount} 项 DLC`
                  : ''}
              </span>
              {(dlcBatchStatus?.failed || (dlcBatchStatus && !dlcBatchStatus.loading && (dlcBatchStatus.unresolved ?? 0) > 0)) && (
                <button type="button" className="btn btn-primary btn-compact" onClick={dlcBatchStatus.onRetry}>
                  重试补全 DLC
                </button>
              )}
            </div>
          )}

          <div className="game-hero-grid">
            {/* Left column: Title + instant inline ownership & goal toggles */}
            <div className="game-hero-controls">
              <div>
                <h1 id="game-title" className="display-lg game-hero-title">
                  {game.nameZh}
                </h1>
                <div className="summary-bar" style={{ marginTop: '6px' }}>
                  <span className="tag tag-blue">{regionMeta.label}</span>
                  {game.catalogMode === 'dynamic' && <span className="tag tag-soft">实时解析</span>}
                  <span>{game.nameEn}</span>
                </div>
              </div>

              <div className="hero-toggle-block">
                <div className="caption-sm" style={{ color: 'var(--color-on-dark-mute)', marginBottom: '6px' }}>
                  你已拥有
                </div>
                <div className="chip-group" role="group" aria-label="选择已拥有版本">
                  <button
                    type="button"
                    className="filter-pill"
                    aria-pressed={ownership.directIds.length === 0}
                    onClick={() => applyPreset(null)}
                  >
                    未购买
                  </button>
                  {editionPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="filter-pill"
                      aria-pressed={selection.presetEditionId === preset.id}
                      onClick={() => applyPreset(preset.id)}
                    >
                      {shortPresetLabel(preset.id, preset.nameZh, preset.editionTier)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="hero-toggle-block">
                <div className="caption-sm" style={{ color: 'var(--color-on-dark-mute)', marginBottom: '6px' }}>
                  想玩到哪一步
                </div>
                <div className="chip-group" role="group" aria-label="选择目标范围">
                  {GOAL_META.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className="filter-pill"
                      aria-pressed={selection.goal === g.id}
                      onClick={() => setGoal(g.id)}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Compact hero cover preview on desktop */}
              <div className="hero-visual game-hero-thumb">
                <div className="hero-visual-media">
                  <SteamImage
                    src={game.headerImage}
                    alt={`${game.nameZh} Steam 商店头图`}
                    appId={game.appId}
                    fallbackTitle={game.nameZh}
                    fallbackHeadingClass="heading-md"
                    priority
                  />
                </div>
              </div>
            </div>

            {/* Right column (immediately below toggles on mobile): Instant Verdict */}
            <aside className="primary-verdict-card" aria-live="polite" aria-label="推荐购买结论">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <span className={`tag ${(isIncompleteView && !report.alreadySatisfied) || (primary && !primary.exhaustive) ? 'tag-warn' : 'tag-blue'}`}>
                  {report.alreadySatisfied
                    ? isIncompleteView
                      ? '已知项已齐'
                      : '无需再买'
                    : report.onlyFreeMissing
                      ? '免费领取'
                      : primary
                        ? !primary.exhaustive
                          ? '未穷尽参考'
                          : isIncompleteView
                            ? '已知参考'
                            : primary.usesEstimatedPrice
                              ? '估算方案'
                              : '推荐方案'
                        : '价格未知'}
                </span>
                <span className="caption-sm" style={{ color: 'var(--color-mute-dark)' }}>
                  {primary?.dataTimestamp
                    ? `采样 ${formatDateShort(primary.dataTimestamp)}`
                    : `核验 ${formatDateShort(game.catalogVerifiedAt)}`}
                </span>
              </div>

              {report.alreadySatisfied ? (
                <>
                  <div className="verdict-price-row">
                    <span className="verdict-total price-num">{formatMoney(0, regionMeta.currency)}</span>
                    <span className="caption-md" style={{ color: 'var(--color-on-dark-mute)' }}>
                      {isIncompleteView ? '已知项已齐' : '无需再买'}
                    </span>
                  </div>
                  <p className="caption-md" style={{ margin: 0, color: 'var(--color-body-dark)' }}>
                    {isIncompleteView
                      ? `已知内容已覆盖「${currentGoalMeta.label}」，但存在未核实版本或未知权益，不能视为已覆盖全部内容。`
                      : `当前已购内容已覆盖「${currentGoalMeta.label}」。`}
                  </p>
                </>
              ) : primary ? (
                <>
                  <div className="verdict-price-row">
                    <span className="verdict-total price-num">
                      {report.onlyFreeMissing ? '免费' : formatMoney(primary.totalMinor, primary.currency)}
                    </span>
                    <span className="caption-sm" style={{ color: 'var(--color-on-dark-mute)' }}>
                      {report.onlyFreeMissing
                        ? formatMoney(0, primary.currency)
                        : primaryAlt && primaryAlt.diffFromPrimaryMinor > 0
                          ? `省 ${formatMoney(primaryAlt.diffFromPrimaryMinor, primary.currency)}`
                          : heroStepLabel}
                    </span>
                  </div>

                  {refCny && (
                    <p className="caption-sm" style={{ margin: 0, color: 'var(--color-mute-dark)' }}>
                      参考折合人民币约 {formatMoney(refCny.cnyMinor, 'CNY')}（{refCny.source} · {refCny.date}，原币结算以 Steam 为准）
                    </p>
                  )}

                  {report.unconfirmedTargetIds.length > 0 && (
                    <div className="notice-bar notice-warn caption-sm" role="status">
                      目标含 {report.unconfirmedTargetIds.length} 项未确认是否已购的 DLC（来自库存导入），暂按保守参考价展示；请先在下方「逐项勾选」确认以免重复购买。
                    </div>
                  )}

                  <p className="caption-sm" style={{ margin: 0, color: 'var(--color-body-dark)' }}>
                    {heroStepLabel}
                    {primary.isOptimalLabel && !report.onlyFreeMissing ? ` · ${primary.isOptimalLabel}` : ''}
                  </p>

                  <ul className="verdict-items">
                    {primary.offers.map((info) => {
                      const tierLbl = getEditionTierLabel(info.offer.editionTier);
                      return (
                        <li key={info.offer.id} className="verdict-item">
                          <span style={{ color: 'var(--color-on-dark)' }}>
                            {info.offer.nameZh}
                            {tierLbl ? ` · ${tierLbl}` : ''}
                            {info.offer.contentsIncomplete ? '（内容待核实）' : ''}
                            {info.isManual ? '（手动报价）' : ''}
                          </span>
                          <span className="price-num" style={{ color: 'var(--color-on-dark)', fontWeight: 600 }}>
                            {info.isFreeClaim ? '免费' : formatMoney(info.priceMinor, info.currency)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="verdict-actions">
                    {isMultiStep ? (
                      <a href="#plans-section" className="btn btn-primary">
                        查看领取与购买步骤
                      </a>
                    ) : singlePrimaryOffer ? (
                      <a
                        href={singleSafeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-commerce"
                      >
                        {singlePrimaryOffer.isFreeClaim ? '去 Steam 免费领取' : '去 Steam 购买'}
                      </a>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div className="verdict-price-row">
                    <span className="verdict-total">价格未知</span>
                  </div>
                  <p className="caption-md" style={{ margin: 0, color: 'var(--color-body-dark)' }}>
                    缺少未过期的 {regionMeta.label} 报价（未按 0 元计算），可前往 Steam 核实或下方手填。
                  </p>
                  <div className="verdict-actions">
                    <a
                      href={game.storeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-commerce"
                    >
                      去 Steam 核实报价
                    </a>
                  </div>
                </>
              )}

              {primary && !primary.exhaustive && (
                <div className="notice-bar notice-warn caption-sm">
                  最优性未经证明（达到计算上限）：当前结果仅为已验证可行方案，请勿视为最终低价保证。
                </div>
              )}
              {isIncompleteView && primary && (
                <div className="notice-bar notice-warn caption-sm">
                  {game.incompleteReason
                    ? game.incompleteReason
                    : '部分候选商品缺价或促销已结束，已排除出当前比较，仅供参考。'}
                </div>
              )}
              {primary?.usesEstimatedPrice && (
                <div className="notice-bar caption-sm" style={{ color: 'var(--color-body-dark)' }}>
                  含「集齐一套」个性化捆绑包，实际金额随 Steam 账号库存变动，当前仅为估算价。
                </div>
              )}
            </aside>
          </div>
        </div>
      </section>

      {/* Band 2: White — Detailed ownership checklist (collapsed by default) & custom goal & share */}
      <section className="band-light" style={{ paddingBlock: '48px' }} aria-labelledby="detail-config-heading">
        <div className="container" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <div>
              <h2 id="detail-config-heading" className="heading-xl">
                精细勾选与目标说明
              </h2>
              <p className="caption-md body-mute-light" style={{ margin: '4px 0 0' }}>
                {currentGoalMeta.desc}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary-light btn-compact"
              onClick={onClearSelection}
            >
              清除本游戏选择
            </button>
          </div>

          <details className="details-panel" open={dlcConfirmSummary.isBaseImported && dlcConfirmSummary.unknownCount > 0 ? true : undefined}>
            <summary>
              逐项勾选已购内容（已选 {ownership.directIds.length} 项{ownership.effectiveIds.length > ownership.directIds.length ? `，含展开共覆盖 ${ownership.effectiveIds.length} 项` : ''}{dlcConfirmSummary.isBaseImported && dlcConfirmSummary.unknownCount > 0 ? ` · ${dlcConfirmSummary.unknownCount} 项 DLC 未知待确认` : ''}）
            </summary>
            {dlcConfirmSummary.isBaseImported && dlcConfirmSummary.unknownCount > 0 && (
              <div className="notice-bar notice-warn caption-sm" style={{ marginTop: '12px' }}>
                此游戏本体来自本地导入库存。因 Steam 公开接口不返回 DLC 所有权，以下 <strong>{dlcConfirmSummary.unknownCount}</strong> 项 DLC 标记为「未知」（未假设未购买），请手动点击确认。
              </div>
            )}
            <div className="check-list" style={{ marginTop: '8px' }}>
              {selectableEntitlements.map((ent) => {
                const isDirect = directOwnedSet.has(ent.id);
                const derivedParents = ownership.derivedBy[ent.id] ?? [];
                const isDerived = !isDirect && derivedParents.length > 0;
                const parentLabel = isDerived ? `${getShortParentLabel(game, derivedParents[0])}已含` : '';
                const isConfirmableDlc =
                  dlcConfirmSummary.isBaseImported &&
                  ent.id !== game.baseEntitlementId &&
                  ent.category !== 'base' &&
                  !ent.isFree &&
                  !ent.includedInBase;
                const dlcStatus: DlcOwnershipStatus = isDirect || isDerived
                  ? 'owned'
                  : importedLibrary?.dlcStatus[getDlcStatusKey(game.appId, ent.id)] ?? 'unknown';
                return (
                  <label key={ent.id} className="check-row" style={{ flexWrap: 'wrap' }}>
                    <input
                      type="checkbox"
                      checked={isDirect || isDerived}
                      disabled={isDerived}
                      onChange={() => toggleOwned(ent.id)}
                    />
                    <span className="check-row-body">
                      <span className="check-row-title">
                        {ent.nameZh}{' '}
                        {isDerived && (
                          <span className="tag tag-soft" style={{ marginLeft: '6px' }}>
                            {parentLabel}
                          </span>
                        )}
                        {isConfirmableDlc && dlcStatus === 'unknown' && (
                          <span className="tag tag-warn" style={{ marginLeft: '6px' }}>
                            未知 · 待确认
                          </span>
                        )}
                        {isConfirmableDlc && dlcStatus === 'unowned' && !isDirect && (
                          <span className="tag tag-soft" style={{ marginLeft: '6px' }}>
                            已确认未购
                          </span>
                        )}
                      </span>
                      <span className="check-row-sub">
                        {getCategoryLabel(ent.category)}
                        {ent.isFree ? ' · 免费' : ''}
                        {ent.shortDesc ? ` · ${ent.shortDesc}` : ''}
                      </span>
                    </span>
                    {isConfirmableDlc && !isDerived && onSetDlcStatus && (
                      <span
                        className="dlc-confirm-btns"
                        onClick={(e) => e.preventDefault()}
                      >
                        <button
                          type="button"
                          className={`filter-pill${dlcStatus === 'owned' ? ' is-active' : ''}`}
                          aria-pressed={dlcStatus === 'owned'}
                          onClick={() => onSetDlcStatus(game.appId, ent.id, 'owned')}
                        >
                          已拥有
                        </button>
                        <button
                          type="button"
                          className={`filter-pill${dlcStatus === 'unowned' ? ' is-active' : ''}`}
                          aria-pressed={dlcStatus === 'unowned'}
                          onClick={() => onSetDlcStatus(game.appId, ent.id, 'unowned')}
                        >
                          未购买
                        </button>
                        <button
                          type="button"
                          className={`filter-pill${dlcStatus === 'unknown' ? ' is-active' : ''}`}
                          aria-pressed={dlcStatus === 'unknown'}
                          onClick={() => onSetDlcStatus(game.appId, ent.id, 'unknown')}
                        >
                          未知
                        </button>
                      </span>
                    )}
                  </label>
                );
              })}

              {crossGameEntitlements.length > 0 && crossGameEntitlements.length <= 6 && (
                <div style={{ paddingTop: '12px' }}>
                  <div className="caption-sm" style={{ color: 'var(--color-mute-light)', marginBottom: '4px' }}>
                    系列捆绑包关联前作（仅影响「集齐一套」折价）：
                  </div>
                  {crossGameEntitlements.map((ent) => (
                    <label key={ent.id} className="check-row">
                      <input
                        type="checkbox"
                        checked={directOwnedSet.has(ent.id)}
                        onChange={() => toggleOwned(ent.id)}
                      />
                      <span className="check-row-body">
                        <span className="check-row-title">{ent.nameZh}</span>
                        <span className="check-row-sub">其他游戏</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              {crossGameEntitlements.length > 6 && (
                <details className="details-panel" style={{ marginTop: '12px' }}>
                  <summary className="caption-sm">
                    系列合集关联的其他游戏/DLC（共 {crossGameEntitlements.length} 项，默认折叠）
                  </summary>
                  <div className="check-list" style={{ marginTop: '8px' }}>
                    {crossGameEntitlements.map((ent) => (
                      <label key={ent.id} className="check-row">
                        <input
                          type="checkbox"
                          checked={directOwnedSet.has(ent.id)}
                          onChange={() => toggleOwned(ent.id)}
                        />
                        <span className="check-row-body">
                          <span className="check-row-title">{ent.nameZh}</span>
                          <span className="check-row-sub">其他关联商品</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </details>

          {selection.goal === 'custom' && (
            <details className="details-panel" open>
              <summary>自选目标内容（已选 {selection.customTargetIds.length} 项）</summary>
              <div className="check-list" style={{ marginTop: '8px' }}>
                {selectableEntitlements.map((ent) => (
                  <label key={ent.id} className="check-row">
                    <input
                      type="checkbox"
                      checked={selection.customTargetIds.includes(ent.id)}
                      onChange={() => toggleCustomTarget(ent.id)}
                    />
                    <span className="check-row-body">
                      <span className="check-row-title">{ent.nameZh}</span>
                      <span className="check-row-sub">{getCategoryLabel(ent.category)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </details>
          )}

          {region !== 'CN' && (
            <p className="caption-sm" style={{ margin: '0', color: 'var(--color-mute-light)' }}>
              {multiRegionMeta.label}说明：{multiRegionMeta.restrictionNote} {REGION_COMPLIANCE_NOTICE}
            </p>
          )}

          <label className="check-row" style={{ borderBottom: 0, padding: '4px 0' }}>
            <input
              type="checkbox"
              checked={includeOwnedInShare}
              onChange={(e) => setIncludeOwnedInShare(e.target.checked)}
            />
            <span className="check-row-body">
              <span className="check-row-title caption-md">分享链接时带上我的已购清单</span>
              <span className="check-row-sub">默认关闭，只分享游戏、地区与目标；所有已购记录仅存本机浏览器。</span>
            </span>
          </label>
        </div>
      </section>

      {/* Band 3: Soft — Step-by-step plans & alternatives */}
      <section id="plans-section" className="band-soft" style={{ paddingBlock: '48px' }} aria-labelledby="plans-heading">
        <div className="container">
          <div className="section-header" style={{ marginBottom: '20px' }}>
            <div>
              <h2 id="plans-heading" className="display-md">
                领取与购买步骤
              </h2>
              <p className="caption-md body-mute-light" style={{ margin: '6px 0 0' }}>
                {report.missingIds.length === 0
                  ? '目标已全部覆盖，无需购买。'
                  : `还缺 ${report.missingIds.length} 项${report.missingIds.length <= 6 ? `：${report.missingIds.map((id) => entById.get(id)?.nameZh ?? id).join('、')}` : ''}`}
              </p>
            </div>
          </div>

          {primary && (
            <div className="plans-grid">
              <PlanCard
                plan={primary}
                game={game}
                isPrimary
                onOpenManualQuote={(id) => setManualOfferId(id)}
              />
              {report.alternatives.map((alt) => (
                <PlanCard
                  key={alt.id}
                  plan={alt}
                  game={game}
                  onOpenManualQuote={(id) => setManualOfferId(id)}
                />
              ))}
            </div>
          )}

          {report.warnings.length > 0 && (
            <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h3 className="heading-md">已排除或需注意的商品</h3>
              {report.warnings.map((w) => (
                <div key={`${w.offerId}-${w.reason}`} className="notice-bar notice-warn" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                  <span>
                    <strong>{w.nameZh}</strong>：{w.reasonText}
                  </span>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {w.reason !== 'blocked_together' && (
                      <button
                        type="button"
                        className="btn btn-secondary-light btn-compact"
                        onClick={() => setManualOfferId(w.offerId)}
                      >
                        填本地报价
                      </button>
                    )}
                    {isSafeSteamStoreUrl(w.storeUrl) && (
                      <a href={w.storeUrl} target="_blank" rel="noopener noreferrer" className="caption-md">
                        Steam 核验 ↗
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Band 4: White — Comparison matrix + collapsed 数据依据 */}
      <section className="band-light" style={{ paddingBlock: '48px' }}>
        <div className="container" style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
          <ComparisonTable key={game.appId} game={game} region={region} directOwnedIds={selection.ownedIds} />

          <PriceHistorySection game={game} region={region} />

          <details className="details-panel" open={Boolean(game.unknownContents && game.unknownContents.length > 0)}>
            <summary>
              数据依据与注意事项
              {game.unknownContents && game.unknownContents.length > 0
                ? `（含 ${game.unknownContents.length} 项未知/待核实）`
                : ''}
            </summary>
            <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                主游戏 AppID：{game.appId} · 目录核验：{formatDateShort(game.catalogVerifiedAt)} · 结算前请以 Steam 结算页为准
              </div>
              {game.unknownContents && game.unknownContents.length > 0 && (
                <div className="notice-bar notice-warn caption-sm">
                  <strong>以下权益/版本未能完整核实（未当成不存在处理）：</strong>
                  <ul style={{ margin: '6px 0 0', paddingLeft: '20px' }}>
                    {game.unknownContents.map((u, idx) => (
                      <li key={idx}>{u}</li>
                    ))}
                  </ul>
                </div>
              )}
              {game.caveats.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {game.caveats.map((c, idx) => (
                    <li key={idx} className="body-mute-light caption-md">
                      {c}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </div>
      </section>

      {manualOffer && (
        <ManualQuoteModal
          offer={manualOffer}
          region={region}
          existingMinor={manualQuotes[`${region}:${manualOffer.id}`]?.priceMinor}
          onSave={onSaveManualQuote}
          onClose={() => setManualOfferId(null)}
        />
      )}
    </>
  );
}
