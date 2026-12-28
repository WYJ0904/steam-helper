import { useState } from 'react';
import type { Entitlement, GameRecord, Offer, StoreRegion } from '../types/catalog';
import { formatMoney } from '../lib/format';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';
import { buildCompleteQuotes, getCategoryLabel, isSnapshotExpired, REGION_CONFIG } from '../solver/recommend';
import type { EffectiveOwnership } from '../solver/ownership';

interface Props {
  game: GameRecord;
  region: StoreRegion;
  ownership: EffectiveOwnership;
  shared: Map<string, number>;
  onNavigate: (path: string) => void;
  onToggle: (id: string) => void;
  onTarget: (ids: string[]) => void;
  onRefresh?: () => void;
}
function StoreLink({ url, label = 'Steam ↗' }: { url: string; label?: string }) {
  return isSafeSteamStoreUrl(url) ? (
    <a className="catalog-link" href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  ) : null;
}

export function LargeCatalog({
  game,
  region,
  ownership,
  shared,
  onNavigate,
  onToggle,
  onTarget,
  onRefresh,
}: Props) {
  const scope = game.storeScope!;
  const { currency } = REGION_CONFIG[region];
  const [filter, setFilter] = useState('any');
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState(false);
  const entities = new Map(game.entitlements.map((e) => [e.id, e]));
  const owned = new Set(ownership.effectiveIds);
  const direct = new Set(ownership.directIds);
  const base = game.baseEntitlementId;
  const now = Date.now();
  const price = (offer: Offer) => {
    const q = offer.prices[region];
    if (!q || q.currency !== currency || q.region !== region || q.priceMinor === null) return '未取得本区报价';
    const age = isSnapshotExpired(q, now);
    if (age.expired || age.promoEnded) return '报价已过期';
    if (q.priceMinor === 0)
      return offer.grants.every((x) => entities.get(x.entitlementId)?.isFree) ? '免费领取' : '需确认';
    if (offer.offerKind === 'complete' && !offer.contentsIncomplete) {
      const personal = buildCompleteQuotes(offer, q, owned, {
        groupsOnly: true,
        isEntitlementFree: (id) => !!entities.get(id)?.isFree,
      }).exactCurrentPrice;
      if (personal !== null && offer.grants.some((g) => owned.has(g.entitlementId)))
        return '约 ' + formatMoney(personal, currency);
    }
    return formatMoney(q.priceMinor, currency);
  };
  const products = game.offers.filter(
    (o) => o.isEditionPreset || o.editionTier === 'upgrade' || o.grants.length > 1 || o.offerKind !== 'fixed',
  );
  const editions = products.filter((o) => o.isEditionPreset || o.editionTier === 'upgrade');
  const others = products.filter((o) => !editions.includes(o));
  const byEntity = new Map<string, Offer[]>();
  for (const o of game.offers)
    for (const g of o.grants) {
      const existing = byEntity.get(g.entitlementId) ?? [];
      existing.push(o);
      byEntity.set(g.entitlementId, existing);
    }
  const product = (o: Offer) => {
    const ids = o.grants.map((x) => x.entitlementId);
    const partial = ids.some((x) => owned.has(x));
    const covered = ids.every((x) => owned.has(x));
    const together = o.offerKind === 'together';
    const requires = o.requires.some((x) => !owned.has(x));
    const foreign = ids.some((x) => entities.get(x)?.isCrossGame);
    const purchaseType =
      o.offerKind === 'complete'
        ? '按缺少内容补齐'
        : together
          ? '必须一起购买'
          : ids.length > 1
            ? '固定价，不扣已购'
            : '';
    const prerequisite =
      o.requires.length > 1
        ? '需先拥有 ' + o.requires.map((id) => entities.get(id)?.nameZh ?? id).join('、')
        : '需先拥有本体';
    const note = covered
      ? '已拥有'
      : o.blockedBy && owned.has(o.blockedBy)
        ? '已拥有本体，整版重购资格未确认'
        : together && partial
          ? '已拥有部分，不能再买'
          : requires
            ? prerequisite
            : !ids.includes(base)
              ? '不含本体'
              : o.editionTier === 'base'
                ? '本体'
                : '含本体';
    const possible = !covered && !o.contentsIncomplete && !foreign;
    return (
      <div className="offer-line" data-product={o.id} key={o.id}>
        <div>
          <div className="catalog-name">{o.nameZh}</div>
          <div className="caption-md body-mute-light">
            {[
              note,
              purchaseType,
              foreign ? '跨作品合集' : '',
              o.contentsIncomplete ? '范围待核实，价格供参考' : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {o.purchaseNote && <div className="caption-md">{o.purchaseNote}</div>}
          {ids.length > 1 && (
            <details>
              <summary>查看包含的 {ids.length} 项内容</summary>
              <ul>
                {ids.map((id) => (
                  <li key={id}>
                    {entities.get(id)?.nameZh ?? id}
                    {entities.get(id)?.isCrossGame ? '（其他游戏）' : ''}
                    {owned.has(id) ? ' · 已拥有' : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="offer-actions">
          <strong className="price-num">{price(o)}</strong>
          {possible && editions.includes(o) && (
            <button
              className="btn btn-secondary-light btn-compact"
              type="button"
              onClick={() => onTarget([...new Set([base, ...ids])])}
            >
              算补齐价
            </button>
          )}
          <StoreLink url={o.storeUrl} />
        </div>
      </div>
    );
  };
  const addOns = game.entitlements.filter(
    (e) => !e.isUnlisted && !e.isPlayableComponent && !e.isCrossGame && e.id !== base && e.appId,
  );
  const byApp = new Set(addOns.map((e) => e.appId));
  const omitted = scope.excluded.filter((e) => !byApp.has(e.appId));
  const selected = addOns.filter((e) => owned.has(e.id)).length;
  const listed = addOns.filter(
    (e) =>
      (filter === 'any' ||
        e.category === filter ||
        (filter === 'owned' && owned.has(e.id)) ||
        (filter === 'missing' && !owned.has(e.id))) &&
      (e.nameZh + ' ' + e.appId)
        .normalize('NFKC')
        .toLowerCase()
        .includes(keyword.normalize('NFKC').trim().toLowerCase()),
  );
  const renderRow = (e: Entitlement) => {
    const possible = byEntity.get(e.id) ?? [];
    const singles = possible
      .filter((o) => o.grants.length === 1 && o.offerKind === 'fixed')
      .sort((a, b) => (a.prices[region]?.priceMinor ?? Infinity) - (b.prices[region]?.priceMinor ?? Infinity));
    const single = singles[0];
    const included = possible.filter((o) => o !== single);
    const checked = owned.has(e.id);
    const via = checked && !direct.has(e.id) ? entities.get(ownership.derivedBy[e.id]?.[0]) : null;
    const supplemental = scope.linkedIds?.includes(e.appId!);
    const separate = scope.otherOffers.filter((o) => o.originId === e.appId);
    const conditional = separate.filter((o) => o.priceMinor !== null && Date.parse(o.validUntil ?? '') > now);
    const category =
      conditional.length > 1 && conditional.every((o) => o.group === 'currency')
        ? '游戏内货币'
        : e.isPreorder
          ? '预购，尚未开放游玩'
          : e.availability === 'timed'
            ? '非永久买断'
            : getCategoryLabel(e.category);
    const text = single
      ? price(single)
      : conditional.length
        ? formatMoney(Math.min(...conditional.map((o) => o.priceMinor!)), currency) +
          (conditional.length > 1 ? ' 起' : '')
        : e.includedInBase
          ? '本体已含'
          : included.length
            ? '随套装获得'
            : e.availability === 'upcoming'
              ? '尚未开售'
              : e.availability === 'timed'
                ? '另列条件'
                : '未单卖';
    const available = !['timed', 'unavailable', 'upcoming'].includes(e.availability ?? '');
    return (
      <div className="add-on-line" data-dlc={e.appId} data-sale={single?.id} key={e.id}>
        <div>
          <label className="check-row">
            {available && (
              <input
                aria-label={'已拥有 ' + e.nameZh}
                type="checkbox"
                checked={checked}
                disabled={!!via || shared.has(e.id)}
                onChange={() => onToggle(e.id)}
              />
            )}
            <span className="check-row-body">
              <span className="check-row-title">{e.nameZh}</span>
              <span className="check-row-sub">
                {[
                  via ? '由 ' + via.nameZh + ' 覆盖' : checked ? '✓ 已拥有' : '',
                  category,
                  supplemental ? '从套装补查' : '',
                  e.availabilityReason,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </label>
          {shared.has(e.id) && (
            <button
              type="button"
              className="catalog-link"
              onClick={() => onNavigate('/game/' + shared.get(e.id) + '/?launcher=' + scope.launcherId)}
            >
              在来源作品中修改 ↗
            </button>
          )}
          {singles.slice(1).map((o) => (
            <div key={o.id} data-variant={o.id}>
              <StoreLink url={o.storeUrl} label={o.nameZh + ' · ' + price(o) + ' ↗'} />
              <span className="caption-sm body-mute-light"> · 另一个购买选项，仅核实到相同授权</span>
            </div>
          ))}
          {!!e.includes?.length && (
            <details className="content-members">
              <summary>
                {e.hasDistinctLicense ? '可玩角色' : '已核实包含内容'} · {e.includes.length} 项
              </summary>
              <span>{e.includes.map((i) => entities.get(i)?.nameZh).join('、')}</span>
            </details>
          )}
          {!single && included.length > 0 && !e.includedInBase && (
            <div className="content-members">
              {included.map((o) => (
                <StoreLink key={o.id} url={o.storeUrl} label={o.nameZh + ' · ' + price(o) + ' ↗'} />
              ))}
            </div>
          )}
        </div>
        <div className="offer-actions">
          <strong className="price-num">{text}</strong>
          <StoreLink
            url={single?.storeUrl ?? (conditional.length === 1 ? conditional[0].url : e.evidence.sourceUrl)}
            label={single ? 'Steam ↗' : '查看详情 ↗'}
          />
        </div>
      </div>
    );
  };
  return (
    <section className="band-light" id="store-catalog" aria-labelledby="catalog-title">
      <div className="container">
        <div className="section-header">
          <h2 className="heading-xl" id="catalog-title">
            版本及 DLC 清单
          </h2>
          <a className="catalog-link" href="#game-title">
            返回购买建议 ↑
          </a>
        </div>
        <p className="caption-md body-mute-light">
          本体、版本和升级包按实际内容列出。补齐价会比较其他能提供这些内容的购买方式。
        </p>
        <div className="catalog-list">{editions.map(product)}</div>
        {others.length > 0 && (
          <details className="details-panel catalog-other">
            <summary>其他套装和组合包（{others.length}）</summary>
            {others.map(product)}
          </details>
        )}
        {scope.otherOffers.length > 0 && (
          <details className="details-panel catalog-other">
            <summary>单独列出的商品与购买条件（{scope.otherOffers.length}）</summary>
            {scope.otherOffers.map((o) => (
              <div className="offer-line" key={o.id} data-extra={o.id}>
                <div>
                  {o.name}
                  <div className="caption-md body-mute-light">{o.reason}</div>
                </div>
                <div className="offer-actions">
                  <strong className="price-num">
                    {o.priceMinor === null
                      ? o.group === 'subscription'
                        ? '需会员资格'
                        : '待核实'
                      : Date.parse(o.validUntil ?? '') > now
                        ? formatMoney(o.priceMinor, currency)
                        : '报价已过期'}
                  </strong>
                  <StoreLink url={o.url} />
                </div>
              </div>
            ))}
          </details>
        )}
        <div className="dlc-title">
          <h3 className="heading-lg">附加内容 · 已拥有 {selected} 项</h3>
          <p className="caption-md body-mute-light">
            {scope.launcherId ? '仅列与本作有明确关联的内容。' : '商店列出 ' + scope.listedIds.length + ' 项，'}
            已核实 {scope.verifiedIds.length} 项常规 DLC
            {scope.linkedIds?.length ? '，另从套装补查 ' + scope.linkedIds.length + ' 项' : ''}。
            试玩、点数混合包、订阅、未发行内容与独立原声带另计。勾选代表已拥有。
          </p>
        </div>
        <div className="catalog-tools">
          <input
            aria-label="查找附加内容"
            type="search"
            placeholder="搜索 DLC 名称或编号"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <select aria-label="筛选附加内容" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="any">全部附加内容</option>
            <option value="owned">已拥有</option>
            <option value="missing">未勾选</option>
            {[...new Set(addOns.map((e) => e.category))].map((c) => (
              <option key={c} value={c}>
                {getCategoryLabel(c)}
              </option>
            ))}
          </select>
        </div>
        <div className="catalog-list">
          {(expanded ? listed : listed.slice(0, 6)).map(renderRow)}
          {!listed.length && <p className="body-mute-light">没有匹配的附加内容。</p>}
          {listed.length > 6 && (
            <button
              type="button"
              className="btn btn-secondary-light btn-compact"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '收起附加内容' : '展开全部 ' + listed.length + ' 项附加内容'}
            </button>
          )}
        </div>
        {omitted.map((e) => (
          <p key={e.appId}>
            {e.name} · {e.reason}{' '}
            <StoreLink url={game.storeUrl.replace('/app/' + game.appId + '/', '/app/' + e.appId + '/')} />
          </p>
        ))}
        <div className="catalog-tools">
          <a className="catalog-link" href="#game-title">
            查看更新后的方案 ↑
          </a>
          {onRefresh && (
            <button className="btn btn-secondary-light btn-compact" onClick={onRefresh} type="button">
              重新查询报价
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
