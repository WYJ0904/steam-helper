import type { GameRecord, StoreRegion } from '../types/catalog';
import { formatMoney } from '../lib/format';
import { getBaseCardPriceInfo } from '../solver/recommend';
import { SteamImage } from './SteamImage';

interface GameTileProps {
  game: GameRecord;
  region: StoreRegion;
  onNavigate: (path: string) => void;
}

export function GameTile({ game, region, onNavigate }: GameTileProps) {
  const priceInfo = getBaseCardPriceInfo(game, region);

  return (
    <a
      href={`/game/${game.appId}/`}
      className="game-tile"
      onClick={(e) => {
        e.preventDefault();
        onNavigate(`/game/${game.appId}/`);
      }}
    >
      <div className="game-tile-media">
        <SteamImage
          src={game.headerImage}
          alt={`${game.nameZh}（${game.nameEn}）Steam 商店头图`}
          appId={game.appId}
          fallbackTitle={game.nameEn}
          fallbackHeadingClass=""
        />
      </div>

      <div className="game-tile-body">
        <h3 className="game-tile-title">{game.nameZh}</h3>
        <div className="caption-sm" style={{ color: 'var(--color-mute-dark)' }}>
          {game.nameEn}
        </div>
        <div className="game-tile-meta">
          <span className="game-tile-counts">
            {game.offers.length} 商品 · {game.entitlements.filter((e) => !e.isCrossGame).length} 内容
          </span>
          <span className="price-num" style={{ color: 'var(--color-on-dark)', fontWeight: 600 }}>
            {priceInfo.priceMinor !== null
              ? `${priceInfo.label} ${formatMoney(priceInfo.priceMinor, priceInfo.currency)}`
              : '价格未知'}
          </span>
        </div>
      </div>
    </a>
  );
}
