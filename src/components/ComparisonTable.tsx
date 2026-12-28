import { useMemo, useState } from 'react';
import type { GameRecord, StoreRegion } from '../types/catalog';
import { buildCompleteQuotes, currentQuote, getCategoryLabel, REGION_CONFIG } from '../solver/recommend';
import { getShortParentLabel, resolveEffectiveOwned } from '../solver/ownership';
import { formatMoney } from '../lib/format';
import { getEditionTierLabel } from '../lib/steamParser';

interface ComparisonTableProps {
  game: GameRecord;
  region: StoreRegion;
  directOwnedIds: string[];
}

export function ComparisonTable({ game, region, directOwnedIds }: ComparisonTableProps) {
  const [onlyDiff, setOnlyDiff] = useState(false);
  const ownership = useMemo(() => resolveEffectiveOwned(game, directOwnedIds), [game, directOwnedIds]);
  const directSet = useMemo(() => new Set(ownership.directIds), [ownership.directIds]);
  const effectiveSet = useMemo(() => new Set(ownership.effectiveIds), [ownership.effectiveIds]);
  const currency = REGION_CONFIG[region].currency;

  // Put edition presets FIRST (e.g. RE4 defaults to Standard vs Gold Edition!)
  const columns = useMemo(() => {
    const presets = game.offers.filter((o) => o.isEditionPreset);
    // Large catalogs already distinguish editions and passes from standalone DLC.
    if (game.storeScope) return presets;
    const others = game.offers.filter(
      (o) =>
        !o.isEditionPreset &&
        (o.offerKind !== 'fixed' ||
          o.grants.some((g) => {
            const cat = game.entitlements.find((e) => e.id === g.entitlementId)?.category;
            return cat === 'story' || cat === 'season_pass';
          })),
    );
    const ordered = [...presets, ...others];
    return (ordered.length >= 2 ? ordered : game.offers).slice(0, 5);
  }, [game]);

  const [mobileLeftId, setMobileLeftId] = useState<string>(columns[0]?.id ?? '');
  const [mobileRightId, setMobileRightId] = useState<string>(columns[1]?.id ?? columns[0]?.id ?? '');

  const membership = useMemo(
    () =>
      new Map(
        columns.map((o) => [
          o.id,
          new Set(
            resolveEffectiveOwned(
              game,
              o.grants.map((g) => g.entitlementId),
            ).effectiveIds,
          ),
        ]),
      ),
    [columns, game],
  );

  const rows = useMemo(() => {
    const ents = game.entitlements.filter((e) => !e.isCrossGame && !e.isPlayableComponent && !e.isUnlisted);
    return ents
      .map((ent) => {
        const flags = columns.map((col) => membership.get(col.id)?.has(ent.id) ?? false);
        const hasDiff = new Set(flags).size > 1;
        return { ent, flags, hasDiff };
      })
      .filter((r) => !onlyDiff || r.hasDiff);
  }, [game, columns, onlyDiff, membership]);

  const colPrice = (offerId: string): string => {
    const o = columns.find((c) => c.id === offerId);
    const snap = o?.prices[region];
    if (!o) return '价格未知';
    const grants = [...(membership.get(o.id) ?? [])];
    if (grants.length && grants.every((g) => effectiveSet.has(g))) {
      return o.offerKind === 'complete' || !currentQuote(snap, region, Date.now())
        ? '已拥有'
        : '已拥有 · 标价 ' + formatMoney(snap.priceMinor, currency);
    }
    if (o.blockedBy && effectiveSet.has(o.blockedBy)) return '整版重购资格待确认';
    if (o.offerKind === 'together' && grants.some((g) => effectiveSet.has(g))) return '已拥有部分，不可购买';
    if (!currentQuote(snap, region, Date.now())) return '价格未知';
    if (o.offerKind === 'complete') {
      const quote = buildCompleteQuotes(o, snap, effectiveSet, {
        groupsOnly: true,
        isEntitlementFree: (id) => game.entitlements.some((e) => e.id === id && e.isFree),
      });
      return quote.exactCurrentPrice === null
        ? '待结算确认'
        : '约 ' + formatMoney(quote.exactCurrentPrice, currency);
    }
    if (snap.priceMinor === 0 && !grants.every((id) => game.entitlements.some((e) => e.id === id && e.isFree)))
      return '价格未知';
    if (o.requires.some((id) => !effectiveSet.has(id)))
      return formatMoney(snap.priceMinor, currency) + ' · 需先满足购买条件';
    return formatMoney(snap.priceMinor, currency);
  };

  const getOwnedLabel = (entId: string): string => {
    if (directSet.has(entId)) return '已拥有';
    const parents = ownership.derivedBy[entId];
    if (parents && parents.length > 0) {
      return `${getShortParentLabel(game, parents[0])}已含`;
    }
    if (effectiveSet.has(entId)) return '已拥有';
    return '未拥有';
  };

  if (columns.length < 2) {
    return null;
  }

  const leftCol = columns.find((c) => c.id === mobileLeftId) ?? columns[0];
  const rightCol = columns.find((c) => c.id === mobileRightId && c.id !== leftCol.id)
    ?? (columns[0].id === leftCol.id ? columns[1] : columns[0]);
  const mobileRows = onlyDiff
    ? rows.filter(({ ent }) => membership.get(leftCol.id)?.has(ent.id) !== membership.get(rightCol.id)?.has(ent.id))
    : rows;

  return (
    <section aria-labelledby="compare-heading">
      <div className="section-header" style={{ marginBottom: '20px' }}>
        <div>
          <h2 id="compare-heading" className="display-md">
            版本与商品差异
          </h2>
          <p className="caption-md body-mute-light" style={{ margin: '6px 0 0' }}>
            包含关系以 Steam 商店公开说明为准，可一键只看不同项。
          </p>
        </div>

        <button
          type="button"
          className="filter-pill"
          aria-pressed={onlyDiff}
          onClick={() => setOnlyDiff((v) => !v)}
        >
          {onlyDiff ? '✓ 只看不同' : '只看不同'}
        </button>
      </div>

      {/* Desktop semantic table */}
      <div className="compare-table-wrap">
        <table className="compare-table">
          <thead>
            <tr>
              <th scope="col" style={{ minWidth: '220px' }}>内容 / 分类</th>
              <th scope="col" style={{ minWidth: '96px' }}>已拥有</th>
              {columns.map((col) => {
                const tierLbl = game.storeScope?(col.requires.length?'需本体':col.editionTier==='base'?'本体':'含本体'):getEditionTierLabel(col.editionTier);
                return (
                  <th key={col.id} scope="col" style={{ minWidth: '148px' }}>
                    <div>
                      {col.nameZh}
                      {tierLbl && (
                        <span className="tag tag-soft" style={{ marginLeft: '6px', fontWeight: 400 }}>
                          {tierLbl}
                        </span>
                      )}
                    </div>
                    <div className="caption-sm price-num" style={{ color: 'var(--color-mute-light)', fontWeight: 400, marginTop: '4px' }}>
                      {colPrice(col.id)}
                      {col.offerKind === 'complete' ? ' · 集齐一套' : col.offerKind === 'together' ? ' · 必须一并' : ''}
                      {col.contentsIncomplete ? ' · 内容待核' : ''}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={2 + columns.length} style={{ textAlign: 'center', color: 'var(--color-mute-light)', padding: '24px' }}>
                  当前对比项在这些版本中完全一致，可关闭「只看不同」查看全部。
                </td>
              </tr>
            ) : (
              rows.map(({ ent, flags, hasDiff }) => (
                <tr key={ent.id} className={hasDiff ? 'is-diff' : undefined}>
                  <td>
                    <div style={{ fontWeight: 500, color: 'var(--color-ink)' }}>{ent.nameZh}</div>
                    <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                      {getCategoryLabel(ent.category)}
                      {ent.isFree ? ' · 免费' : ''}
                    </div>
                  </td>
                  <td>{getOwnedLabel(ent.id)}</td>
                  {flags.map((inc, idx) => (
                    <td key={columns[idx].id} style={{ fontWeight: inc ? 600 : 400, color: inc ? 'var(--color-primary-pressed)' : 'var(--color-mute-light)' }}>
                      {inc ? '包含' : '—'}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile two-plan switcher */}
      <div className="compare-mobile">
        <div className="compare-mobile-selects">
          <label>
            <span className="caption-sm" style={{ display: 'block', marginBottom: '4px', color: 'var(--color-mute-light)' }}>方案 A</span>
            <select
              className="text-input"
              aria-label="左侧对比方案"
              value={leftCol.id}
              onChange={(e) => setMobileLeftId(e.target.value)}
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id} disabled={c.id === rightCol.id}>
                  {c.nameZh}（{colPrice(c.id)}）
                </option>
              ))}
            </select>
            <span className="caption-md" style={{ display: 'block', overflowWrap: 'anywhere' }}>
              {leftCol.nameZh} · {colPrice(leftCol.id)}
            </span>
          </label>
          <label>
            <span className="caption-sm" style={{ display: 'block', marginBottom: '4px', color: 'var(--color-mute-light)' }}>方案 B</span>
            <select
              className="text-input"
              aria-label="右侧对比方案"
              value={rightCol.id}
              onChange={(e) => setMobileRightId(e.target.value)}
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id} disabled={c.id === leftCol.id}>
                  {c.nameZh}（{colPrice(c.id)}）
                </option>
              ))}
            </select>
            <span className="caption-md" style={{ display: 'block', overflowWrap: 'anywhere' }}>
              {rightCol.nameZh} · {colPrice(rightCol.id)}
            </span>
          </label>
        </div>

        <div style={{ borderTop: '1px solid var(--color-ash-light)' }}>
          {onlyDiff && mobileRows.length === 0 && (
            <p className="caption-md body-mute-light" role="status">
              当前两项已核实的内容没有差异，可关闭「只看不同」查看全部。
            </p>
          )}
          {mobileRows.map(({ ent }) => {
            const hasL = membership.get(leftCol.id)?.has(ent.id);
            const hasR = membership.get(rightCol.id)?.has(ent.id);
            const ownedLabel = getOwnedLabel(ent.id);
            return (
              <div key={ent.id} className="compare-mobile-row">
                <div>
                  <span style={{ fontWeight: 600 }}>{ent.nameZh}</span>{' '}
                  <span className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                    ({getCategoryLabel(ent.category)}{ownedLabel !== '未拥有' ? ` · ${ownedLabel}` : ''})
                  </span>
                </div>
                <div className="compare-mobile-pair caption-md">
                  <div style={{ color: hasL ? 'var(--color-primary-pressed)' : 'var(--color-mute-light)' }}>
                    A：{hasL ? '包含' : '不含'}
                  </div>
                  <div style={{ color: hasR ? 'var(--color-primary-pressed)' : 'var(--color-mute-light)' }}>
                    B：{hasR ? '包含' : '不含'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
