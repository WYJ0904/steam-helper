interface FooterProps {
  onNavigate: (path: string) => void;
}

export function Footer({ onNavigate }: FooterProps) {
  const go = (path: string, e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <footer className="site-footer" role="contentinfo">
      <div className="container">
        <div className="footer-grid">
          <div>
            <p className="heading-md" style={{ color: 'var(--color-on-primary)', marginBottom: '8px' }}>
              TheWYJ · Steam 选购助手
            </p>
            <p className="caption-sm" style={{ margin: 0, color: 'rgba(255,255,255,0.88)', maxWidth: '420px' }}>
              数据来源：Steam 公开商店页面。免登录本地计算，下单前请以 Steam 结算页为准。
            </p>
          </div>

          <div className="footer-inline-col">
            <h2 className="footer-heading">入口</h2>
            <ul className="footer-links">
              <li><a href="/" onClick={(e) => go('/', e)}>首页</a></li>
              <li><a href="/saved/" onClick={(e) => go('/saved/', e)}>收藏与最近</a></li>
            </ul>
          </div>

          <div className="footer-inline-col">
            <h2 className="footer-heading">署名</h2>
            <ul className="footer-links">
              <li><a href="https://www.thewyj.uk">Original software by WYJ0904 — https://www.thewyj.uk</a></li>
              <li><a href="https://github.com/WYJ0904/steam-helper">源代码与许可</a></li>
              <li><span className="caption-sm">视觉规范：VoltAgent/awesome-design-md (MIT)</span></li>
              <li><span className="caption-sm">非 Valve / Steam / Sony 官方网站</span></li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>© 2026 TheWYJ</span>
          <span>不读取账号、不代购、不收款</span>
        </div>
      </div>
    </footer>
  );
}
