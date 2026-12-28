import { useState } from 'react';
import type { Offer, StoreRegion } from '../types/catalog';
import { REGION_CONFIG } from '../solver/recommend';
import { MULTI_REGION_META } from '../lib/regions';
import { parseUserPriceToMinor } from '../lib/format';

interface ManualQuoteModalProps {
  offer: Offer;
  region: StoreRegion;
  existingMinor?: number;
  onSave: (offerId: string, priceMinor: number | null) => void;
  onClose: () => void;
}

export function ManualQuoteModal({
  offer,
  region,
  existingMinor,
  onSave,
  onClose,
}: ManualQuoteModalProps) {
  const meta = REGION_CONFIG[region];
  const displayDecimals = MULTI_REGION_META[region].displayDecimals;
  const [raw, setRaw] = useState(
    existingMinor !== undefined
      ? displayDecimals === 0
        ? String(Math.round(existingMinor / 100))
        : (existingMinor / 100).toFixed(2)
      : '',
  );
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const minor = parseUserPriceToMinor(raw);
    if (minor === null) {
      setError(`请输入有效的 ${meta.currency} 金额（最多两位小数，例如 49.50）。`);
      return;
    }
    onSave(offer.id, minor);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-quote-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div>
          <span className="tag tag-soft">仅本机生效</span>
          <h2 id="manual-quote-title" className="heading-lg" style={{ marginTop: '8px' }}>
            填写手动报价
          </h2>
          <p className="caption-md body-mute-light" style={{ margin: '6px 0 0' }}>
            {offer.nameZh}（{offer.id}）· {meta.label}
          </p>
        </div>

        <div className="notice-bar">
          手动填写的价格仅保存在你的浏览器中，用于按你 Steam 结算页的实际价格重新计算，始终标注「手动报价」，不会混入公共价格库。
        </div>

        {offer.offerKind==='complete'&&<p className="caption-md">此报价只适用于当前需要补齐的内容。更改已购清单后，请按 Steam 结算页重新填写。</p>}
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <label>
            <span className="caption-md" style={{ display: 'block', marginBottom: '6px', fontWeight: 600 }}>
              你在 Steam 看到的结算价（{meta.symbol} {meta.currency}）
            </span>
            <input
              type="text"
              inputMode="decimal"
              className="text-input price-num"
              placeholder={displayDecimals === 0 ? '例如 997' : '例如 49.50'}
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setError('');
              }}
              autoFocus
            />
          </label>

          {error && (
            <div className="caption-md" style={{ color: 'var(--color-warning)' }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            <button type="submit" className="btn btn-primary btn-compact">
              保存并重算
            </button>
            {existingMinor !== undefined && (
              <button
                type="button"
                className="btn btn-secondary-light btn-compact"
                onClick={() => {
                  onSave(offer.id, null);
                  onClose();
                }}
              >
                清除手动报价
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary-light btn-compact"
              onClick={onClose}
            >
              取消
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
