import { useEffect, useState } from 'react';
import type { GameRecord, StoreRegion } from '../types/catalog';
import { formatMoney } from '../lib/format';
import { currentQuote, REGION_CONFIG } from '../solver/recommend';
import { isSafeSteamStoreUrl } from '../lib/steamUrl';
import { SteamImage } from '../components/SteamImage';

interface Props {
  game: GameRecord;
  region: StoreRegion;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
}

export function LauncherPage({ game, region, onNavigate, onRefresh }: Props) {
  const scope = game.storeScope!;
  const titles = scope.titles ?? [];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const next = titles
      .flatMap((t) => t.offers.flatMap((o) => [o.prices[region]?.validUntil, o.prices[region]?.promoEndsAt]))
      .map((s) => Date.parse(s ?? ''))
      .filter((t) => t > now);
    if (!next.length) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2_000_000_000, Math.max(1, Math.min(...next) - Date.now() + 1)),
    );
    return () => window.clearTimeout(timer);
  }, [titles, region, now]);
  const groups = [
    ['通过统一启动器运行', true],
    ['独立安装的作品', false],
  ] as const;
  return (
    <section className="band-dark game-hero-band launcher" aria-labelledby="launcher-title">
      <div className="container">
        <div className="game-topbar">
          <button type="button" className="catalog-link" onClick={() => onNavigate('/')}>
            ← 返回搜索
          </button>
          {isSafeSteamStoreUrl(game.storeUrl) && (
            <a className="catalog-link" href={game.storeUrl} target="_blank" rel="noopener noreferrer">
              Steam 启动器页面 ↗
            </a>
          )}
        </div>
        <h1 id="launcher-title" className="display-lg game-hero-title">
          {game.nameZh} · 选择作品
        </h1>
        <p className="launcher-note">
          拥有启动器不代表已购买各代游戏。选定作品后，再比较版本、查看已购内容和补齐价格。
        </p>
        <div className="summary-bar">
          <span>{REGION_CONFIG[region].label}</span>
          <span>
            启动器列出 {scope.listedIds.length} 项附加内容，其中 {scope.verifiedIds.length} 项为已核实的常规
            DLC。点数与赛季包单列。
          </span>
        </div>
        {(!titles.length || scope.retryAt) && (
          <p role="status">有些作品或附加内容暂时未能加载，可稍后重新查询。</p>
        )}
        {groups.map(([label, hosted]) => {
          const members = titles.filter((t) => !!t.storeScope?.requiresLauncher === hosted);
          if (!members.length) return null;
          return (
            <div key={label} className="launcher-group">
              <h2 className="heading-lg">{label}</h2>
              <div className="launcher-grid">
                {members.map((t) => {
                  const base = t.offers.find((o) => o.editionTier === 'base');
                  const snapshot = base?.prices[region];
                  const price = currentQuote(snapshot, region, now)
                    ? snapshot.priceMinor === 0
                      ? '免费游玩'
                      : formatMoney(snapshot.priceMinor, snapshot.currency)
                    : '暂未取得本区有效报价';
                  const path = '/game/' + t.appId + '/?launcher=' + game.appId;
                  const name = base && /[\u3400-\u9fff]/.test(base.nameZh) ? base.nameZh : t.nameZh;
                  return (
                    <article key={t.appId} data-work={t.appId}>
                      <a
                        href={path}
                        onClick={(e) => {
                          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                            e.preventDefault();
                            onNavigate(path);
                          }
                        }}
                      >
                        <div className="launcher-art">
                          <SteamImage
                            src={t.headerImage}
                            alt=""
                            appId={t.appId}
                            fallbackTitle={name}
                            fallbackHeadingClass="heading-md"
                          />
                        </div>
                        <div className="launcher-caption">
                          <h3 className="heading-md">{name}</h3>
                          <span className="caption-md">{t.storeScope?.modes?.join(' · ') || '查看作品介绍'}</span>
                          <strong className="price-num">
                            {base && snapshot?.priceMinor ? '标准版 ' : ''}
                            {price}
                          </strong>
                          <span className="catalog-link">查看版本与购买方案 →</span>
                        </div>
                      </a>
                      {isSafeSteamStoreUrl(t.storeUrl) && (
                        <a className="catalog-link" href={t.storeUrl} target="_blank" rel="noopener noreferrer">
                          Steam 商店 ↗
                        </a>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          );
        })}
        <button className="btn btn-secondary-dark btn-compact" type="button" onClick={onRefresh}>
          重新查询作品与报价
        </button>
      </div>
    </section>
  );
}
