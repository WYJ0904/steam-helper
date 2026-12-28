import type { GameRecord } from '../types/catalog';
import type { ComputedPlan } from '../solver/recommend';
import { formatDateShort, formatDelta, formatMoney } from '../lib/format';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';

interface PlanCardProps {
  plan: ComputedPlan;
  game: GameRecord;
  isPrimary?: boolean;
  onOpenManualQuote: (offerId: string) => void;
}

export function PlanCard({ plan, game, isPrimary = false, onOpenManualQuote }: PlanCardProps) {
  const entById = new Map(game.entitlements.map((e) => [e.id, e]));

  const stepHeadline =
    plan.paidOffers.length === 0 && plan.freeOffers.length === 0
      ? '无需再买'
      : plan.paidOffers.length === 0 && plan.freeOffers.length > 0
        ? `免费领取 ${plan.freeOffers.length} 项`
        : plan.freeOffers.length > 0
          ? `购买 ${plan.paidOffers.length} 项，免费领取 ${plan.freeOffers.length} 项`
          : `购买 ${plan.paidOffers.length} 项`;

  return (
    <article className={`plan-card${isPrimary ? ' is-primary' : ''}`}>
      <div className="plan-card-header">
        <div>
          <span className={`tag ${isPrimary ? 'tag-blue' : 'tag-soft'}`}>{plan.label}</span>
          <h3 className="heading-md" style={{ marginTop: '8px' }}>
            {stepHeadline}
          </h3>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div className="heading-xl price-num" style={{ fontWeight: 400, color: 'var(--color-ink)' }}>
            {formatMoney(plan.totalMinor, plan.currency)}
          </div>
          {!isPrimary && (
            <div className="caption-sm price-num" style={{ color: 'var(--color-mute-light)' }}>
              较推荐 {formatDelta(plan.diffFromPrimaryMinor, plan.currency)}
            </div>
          )}
        </div>
      </div>

      <p className="caption-md" style={{ margin: 0, color: 'var(--color-body-light)' }}>
        {plan.summary}
        {isPrimary && plan.isOptimalLabel ? ` ${plan.isOptimalLabel}` : ''}
        {plan.dataTimestamp ? ` · 采样 ${formatDateShort(plan.dataTimestamp)}` : ''}
      </p>

      {plan.offers.length > 0 && (
        <ul className="plan-meta-list" style={{ borderTop: '1px solid var(--color-ash-light)', paddingTop: '12px' }}>
          {plan.offers.map((info) => {
            const safeUrl = isSafeSteamStoreUrl(info.offer.storeUrl) ? info.offer.storeUrl : game.storeUrl;
            return (
              <li
                key={info.offer.id} data-step={info.offer.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  paddingBottom: '12px',
                  borderBottom: '1px solid var(--color-hairline-light)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px' }}>
                  <span style={{ fontWeight: 600, color: 'var(--color-ink)' }}>{info.offer.nameZh}</span>
                  <span className="price-num" style={{ fontWeight: 600, color: 'var(--color-ink)' }}>
                    {info.isFreeClaim ? '免费' : formatMoney(info.priceMinor, info.currency)}
                  </span>
                </div>
                <div className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                  {info.isManual
                    ? '手动报价（仅本机）'
                    : info.isFreeClaim
                      ? info.offer.requires.length ? '满足前置条件后可免费领取' : '可免费领取'
                      : info.promoLabel
                        ? info.promoLabel
                        : info.offer.offerKind === 'complete'
                          ? '集齐一套（个性化估算）'
                          : info.offer.offerKind === 'together'
                            ? '必须一并购买'
                            : info.offer.grants.length>1?'固定价套装':info.offer.requires.length?'需先拥有本体':'单品'}
                  {info.isEstimated ? ' · 以结算页为准' : ''}
                </div>
                {info.offer.purchaseNote && (
                  <div className="caption-sm" style={{ color: 'var(--color-body-light)' }}>
                    {info.offer.purchaseNote}
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                  <a
                    href={safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-commerce btn-compact"
                  >
                    {info.isFreeClaim ? '去 Steam 免费领取' : '去 Steam 购买'}
                  </a>
                  {!info.isFreeClaim && (
                    <button
                      type="button"
                      className="btn btn-secondary-light btn-compact"
                      onClick={() => onOpenManualQuote(info.offer.id)}
                    >
                      改填本地报价
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="caption-md" style={{ display: 'flex', flexDirection: 'column', gap: '4px', color: 'var(--color-body-light)' }}>
        <div>覆盖缺口：{plan.coversTargetIds.length} 项目标内容</div>
        {plan.duplicateIds.length > 0 && (
          <div style={{ color: 'var(--color-warning)' }}>
            包含你已拥有的重复项：{plan.duplicateIds.map((id) => entById.get(id)?.nameZh ?? id).join('、')}（固定价套装不扣减）。
          </div>
        )}
        {plan.extraIds.length > 0 && (
          <div>
            额外附带：{plan.extraIds.map((id) => entById.get(id)?.nameZh ?? id).join('、')}
          </div>
        )}
      </div>

      {plan.offers.length > 0 && (
        <details className="plan-evidence">
          <summary>为什么这样买 · 查看数据依据</summary>
          <ul className="plan-meta-list" style={{ marginTop: '8px' }}>
            {plan.offers.map((info) => (
              <li key={info.offer.id} style={{ paddingBottom: '8px' }}>
                <div style={{ fontWeight: 600, color: 'var(--color-ink)' }}>
                  {info.offer.nameZh}（{info.offer.id}）
                </div>
                <div>
                  价格来源：
                  {isSafeSteamStoreUrl(info.sourceUrl) ? (
                    <a href={info.sourceUrl} target="_blank" rel="noopener noreferrer">
                      {info.sourceLabel}
                    </a>
                  ) : (
                    info.sourceLabel
                  )}
                  {info.fetchedAt ? ` · ${formatDateShort(info.fetchedAt)}` : ''}
                  {info.promoEndsAt ? ` · 促销预计截止 ${formatDateShort(info.promoEndsAt)}` : ''}
                </div>
                <div>
                  包含内容：
                  {info.offer.grants
                    .map((g) => `${entById.get(g.entitlementId)?.nameZh ?? g.entitlementId}${g.evidence.humanVerified ? '（已核）' : '（待复核）'}`)
                    .join('、')}
                </div>
                {info.note && <div>备注：{info.note}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
