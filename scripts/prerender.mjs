import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const ssrEntry = path.join(rootDir, 'dist-ssr', 'entry-server.js');
const ORIGIN = new URL(process.env.SITE_ORIGIN || 'https://steam.thewyj.uk').origin;

const template = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const { renderRoute, GAMES } = await import(pathToFileURL(ssrEntry).href);

function writePage(routePath, title, description, canonicalPath, extraHead = '') {
  const html = renderRoute(routePath);
  const head = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description.replace(/"/g, '&quot;')}" />`,
    `<link rel="canonical" href="${ORIGIN}${canonicalPath}" />`,
    extraHead,
  ]
    .filter(Boolean)
    .join('\n    ');

  let page = template
    .replace(/<title>[^<]*<\/title>\s*/, '')
    .replace(/<meta name="description"[^>]*>\s*/, '')
    .replace('<!--ssr-head-->', head)
    .replace('<!--ssr-html-->', html);

  const outFile =
    routePath === '/'
      ? path.join(distDir, 'index.html')
      : path.join(distDir, routePath.replace(/^\/|\/$/g, ''), 'index.html');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, page, 'utf8');
}

// Home
writePage(
  '/',
  'TheWYJ · Steam 版本与 DLC 选购助手',
  '用中文或英文搜索 Steam 游戏，勾选已拥有内容和目标，直接看清还缺什么、哪几个商品能买齐、各花多少。免登录本地计算。',
  '/',
);

// Saved / recent
writePage(
  '/saved/',
  '收藏与最近查看 · TheWYJ Steam 选购助手',
  '查看你在本机保存的 Steam 游戏收藏与最近比价记录，可逐项清除。',
  '/saved/',
  '<meta name="robots" content="noindex,follow" />',
);

// Per-game prerendered pages
for (const game of GAMES) {
  writePage(
    `/game/${game.appId}/`,
    `${game.nameZh}（${game.nameEn}）版本与 DLC 怎么买 · TheWYJ`,
    game.shortSummary,
    `/game/${game.appId}/`,
  );
}

// Real 404 page (uses client createRoot so dynamic /game/<id>/ URLs show exact uncataloged ID without hydration mismatch)
const notFoundHtml = renderRoute('/not-found/');
fs.writeFileSync(
  path.join(distDir, '404.html'),
  template
    .replace(/<title>[^<]*<\/title>\s*/, '')
    .replace(/<meta name="description"[^>]*>\s*/, '')
    .replace(
      '<!--ssr-head-->',
      `<title>页面不存在 · TheWYJ Steam 选购助手</title>\n    <meta name="robots" content="noindex,nofollow" />`,
    )
    .replace('<div id="root"><!--ssr-html--></div>', `<div id="root" data-no-hydrate="true">${notFoundHtml}</div>`),
  'utf8',
);

// Sitemap (production-ready; preview Worker enforces X-Robots-Tag noindex & preview robots.txt)
const sitemapUrls = [
  `${ORIGIN}/`,
  ...GAMES.map((g) => `${ORIGIN}/game/${g.appId}/`),
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(distDir, 'sitemap.xml'), sitemap, 'utf8');

// Clean up temporary SSR bundle so dist-ssr never lingers as accidental asset
fs.rmSync(path.join(rootDir, 'dist-ssr'), { recursive: true, force: true });

console.log(`[prerender] OK: generated /, /saved/, ${GAMES.length} game pages, 404.html, and sitemap.xml in dist/.`);
