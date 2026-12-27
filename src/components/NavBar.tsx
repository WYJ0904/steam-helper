import { useState } from 'react';
import type { StoreRegion } from '../types/catalog';
import { isSupportedRegion, MULTI_REGION_LIST } from '../lib/regions';

interface NavBarProps {
  currentPath: string;
  region: StoreRegion;
  favoritesCount: number;
  onRegionChange: (region: StoreRegion) => void;
  onNavigate: (path: string) => void;
}

export function NavBar({
  currentPath,
  region,
  favoritesCount,
  onRegionChange,
  onNavigate,
}: NavBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLink = (path: string, e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    setMenuOpen(false);
    onNavigate(path);
  };

  return (
    <header className="primary-nav" role="banner">
      <div className="primary-nav-inner">
        <a
          href="/"
          className="brand-wordmark"
          onClick={(e) => handleLink('/', e)}
          aria-label="TheWYJ Steam 选购助手首页"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 32 32"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <rect width="32" height="32" rx="6" fill="#181818" />
            <path d="M8 9h16v3.5h-6.2V23h-3.6V12.5H8V9z" fill="#0070d1" />
            <rect x="20" y="19.5" width="4" height="3.5" fill="#d53b00" />
          </svg>
          <span>TheWYJ</span>
          <span className="brand-sub">Steam 选购助手</span>
        </a>

        <nav className="nav-links" aria-label="主导航">
          <a
            href="/"
            className="nav-link"
            aria-current={currentPath === '/' ? 'page' : undefined}
            onClick={(e) => handleLink('/', e)}
          >
            首页
          </a>
          <a
            href="/saved/"
            className="nav-link"
            aria-current={currentPath === '/saved/' ? 'page' : undefined}
            onClick={(e) => handleLink('/saved/', e)}
          >
            收藏与最近{favoritesCount > 0 ? ` (${favoritesCount})` : ''}
          </a>
        </nav>

        <div className="nav-actions">
          <label className="nav-region-wrap">
            <span className="sr-only">选择 Steam 商店地区</span>
            <select
              className="region-select"
              aria-label="Steam 商店地区"
              value={region}
              onChange={(e) => {
                const next = e.target.value;
                if (isSupportedRegion(next)) onRegionChange(next);
              }}
            >
              {MULTI_REGION_LIST.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label.replace(/ \(.+\)$/, '')} {r.shortLabel}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="nav-menu-btn"
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-drawer"
            aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {menuOpen ? (
                <path d="M18 6L6 18M6 6l12 12" />
              ) : (
                <path d="M4 7h16M4 12h16M4 17h16" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {menuOpen && (
        <nav id="mobile-nav-drawer" className="nav-drawer" aria-label="移动端导航">
          <a
            href="/"
            className="nav-link"
            aria-current={currentPath === '/' ? 'page' : undefined}
            onClick={(e) => handleLink('/', e)}
          >
            首页
          </a>
          <a
            href="/saved/"
            className="nav-link"
            aria-current={currentPath === '/saved/' ? 'page' : undefined}
            onClick={(e) => handleLink('/saved/', e)}
          >
            收藏与最近{favoritesCount > 0 ? ` (${favoritesCount})` : ''}
          </a>
        </nav>
      )}
    </header>
  );
}
