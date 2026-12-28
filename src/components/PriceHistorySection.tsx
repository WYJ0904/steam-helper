import { useEffect, useState } from 'react';
import type { GameRecord, StoreRegion } from '../types/catalog';
import { formatDateShort, formatMoney } from '../lib/format';
import type { OfferHistorySummary } from '../lib/priceHistory';

interface PriceHistorySectionProps {
  game: GameRecord;
  region: StoreRegion;
}

interface HistoryApiResponse {
  appid: number;
  region: StoreRegion;
  lowScope: 'since_tracking_started';
  note: string;
  summaries: OfferHistorySummary[];
}

export function PriceHistorySection({ game, region }: PriceHistorySectionProps) {
  const [history, setData] = useState<HistoryApiResponse | null>(null);
  const data=history?.appid===game.appId && history.region===region?history:null;
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setLoading(true);
    const ctrl=new AbortController();
    fetch(`/api/history/${game.appId}?region=${region}`,{signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(8000)])})
      .then((res) => (res.ok ? res.json() : null))
      .then((json: HistoryApiResponse | null) => {
        if (!cancelled && json && Array.isArray(json.summaries)) {
          setData(json);
        }
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [game.appId, region]);

  const offerNameById = new Map(game.offers.map((o) => [o.id, o.nameZh]));

  return (
    <details className="details-panel">
      <summary>
        价格快照与记录最低价（仅本站记录以来 · 非 Steam 全历史最低）
      </summary>
      <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div className="notice-bar caption-sm">
          {data?.note ??
            '仅展示本站开始记录以来的价格，历史价格不参与当前方案计算。'}
        </div>

        {loading && (
          <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: 0 }}>
            正在读取 {region} 区快照记录…
          </p>
        )}

        {!loading && data && data.summaries.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table className="compare-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th scope="col">商品</th>
                  <th scope="col">记录起点</th>
                  <th scope="col">最新价</th>
                  <th scope="col">记录最低</th>
                  <th scope="col">采样数</th>
                  <th scope="col">促销变化</th>
                </tr>
              </thead>
              <tbody>
                {data.summaries.map((s) => (
                  <tr key={`${s.offerId}-${s.region}`}>
                    <td>{offerNameById.get(s.offerId) ?? s.offerId}</td>
                    <td className="caption-sm">{formatDateShort(s.trackingStartedAt)}</td>
                    <td className="price-num">
                      {formatMoney(s.latestPriceMinor, s.currency)}
                      {s.latestDiscountPercent > 0 ? ` (-${s.latestDiscountPercent}%)` : ''}
                    </td>
                    <td className="price-num">
                      {formatMoney(s.lowPriceMinor, s.currency)}
                      <span className="caption-sm" style={{ color: 'var(--color-mute-light)', display: 'block' }}>
                        {formatDateShort(s.lowRecordedAt)}
                        {s.isAtTrackedLow ? ' · 当前持平' : ''}
                      </span>
                    </td>
                    <td className="price-num">{s.sampleCount}</td>
                    <td className="caption-sm">
                      {s.promoChanges.length > 0
                        ? s.promoChanges[0].kind === 'promo_started'
                          ? `开始促销 (${formatDateShort(s.promoChanges[0].at)})`
                          : s.promoChanges[0].kind === 'promo_ended'
                            ? `结束促销 (${formatDateShort(s.promoChanges[0].at)})`
                            : s.promoChanges[0].kind === 'price_drop'
                              ? `降价 (${formatDateShort(s.promoChanges[0].at)})`
                              : s.promoChanges[0].kind === 'discount_changed'
                                ? `折扣变动 (${formatDateShort(s.promoChanges[0].at)})`
                                : `涨价 (${formatDateShort(s.promoChanges[0].at)})`
                        : '暂无波动'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && (!data || data.summaries.length === 0) && (
          <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: 0 }}>
            当前 {region} 区暂无累积快照记录。随着定时刷新或本地采集推进，将自动记录最低价与促销变化。
          </p>
        )}
      </div>
    </details>
  );
}
