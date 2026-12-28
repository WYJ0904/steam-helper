import { useEffect, useState } from 'react';
import type { CurrencyCode, StoreRegion } from '../types/catalog';
import { REGION_CONFIG } from '../solver/recommend';
import { formatMoney } from '../lib/format';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';

interface SubOrBundlePageProps {
  kind: 'sub' | 'bundle';
  id: number;
  region: StoreRegion;
  onNavigate: (path: string) => void;
}

interface PackageResponse {
  kind: 'sub' | 'bundle';
  id: number;
  status: string;
  name?: string;
  priceMinor?: number | null;
  currency?: CurrencyCode;
  apps?: Array<{ appid: number; name: string }>;
  storeUrl: string;
  message?: string;
}

export function SubOrBundlePage({ kind, id, region, onNavigate }: SubOrBundlePageProps) {
  const [data, setData] = useState<PackageResponse | null>(null);
  const [retry,setRetry]=useState(0);
  const [loading, setLoading] = useState(true);
  const regionMeta = REGION_CONFIG[region];

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setData(null);
    const ctrl=new AbortController();
    fetch(`/api/${kind}/${id}?region=${region}`,{signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(14000)])})
      .then((r) => r.json())
      .then((json) => {
        if(json.kind!==kind || json.id!==id || json.region!==region ||
          (json.priceMinor!=null && (json.currency!==regionMeta.currency||!Number.isSafeInteger(json.priceMinor)||json.priceMinor<=0)))throw new Error('Invalid regional offer');
        if (!cancelled) setData(json as PackageResponse);
      })
      .catch(() => {
        if (!cancelled) {
          setData({
            kind,
            id,
            status: 'upstream_error',
            storeUrl: `https://store.steampowered.com/${kind}/${id}/?l=schinese`,
            message: '暂无法读取该商品信息，请直接前往 Steam 查看。',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [kind, id, region, retry, regionMeta.currency]);

  const kindLabel = kind === 'sub' ? '程序包' : '捆绑包';
  useEffect(()=>{
    document.title=(data?.name || kindLabel+' '+id)+' · TheWYJ Steam 选购助手';
  },[data?.name,kindLabel,id]);

  return (
    <section className="band-light" style={{ minHeight: '55vh' }}>
      <div className="container" style={{ maxWidth: '720px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <a
          href="/"
          className="caption-md"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
        >
          ← 返回搜索
        </a>
        <span className="tag tag-soft" style={{ width: 'fit-content' }}>
          {kindLabel} · {kind}/{id}
        </span>
        <h1 className="display-lg">
          {loading ? `正在查询 ${kind}/${id}…` : data?.name || `${kindLabel} ${id}`}
        </h1>
        {data?.priceMinor !== null && data?.priceMinor !== undefined && data.currency && (
          <div className="heading-xl price-num">{formatMoney(data.priceMinor, data.currency)}</div>
        )}
        <p className="body-md body-mute-light" style={{ margin: 0 }}>
          {data?.message || `${regionMeta.label} · 购买前请在 Steam 核对包含内容。`}
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
          {data && data.status!=='ok' && <button className="btn btn-primary" onClick={()=>setRetry(x=>x+1)}>重试查询</button>}
          <a
            href={
              data?.storeUrl && isSafeSteamStoreUrl(data.storeUrl)
                ? data.storeUrl
                : `https://store.steampowered.com/${kind}/${id}/?l=schinese`
            }
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-commerce"
          >
            前往 Steam 查看
          </a>
        </div>

        {data?.apps && data.apps.length > 0 && (
          <div style={{ marginTop: '12px', borderTop: '1px solid var(--color-ash-light)' }}>
            <h2 className="heading-md" style={{ paddingBlock: '12px' }}>包含商品</h2>
            {data.apps.map((a) => (
              <div key={a.appid} className="support-row">
                <a
                  href={`/game/${a.appid}/`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(`/game/${a.appid}/`);
                  }}
                >
                  {a.name}
                </a>
                <span className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>AppID {a.appid}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
