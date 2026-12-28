# Steam 版本与 DLC 选购助手

按已拥有的内容和目标 DLC 比较可购买的版本与组合。

Compare Steam editions and DLC bundles against an existing library.

[官网](https://steam.thewyj.uk/) · [GitHub](https://github.com/WYJ0904/steam-helper) · [AGPL-3.0-only](LICENSE) · [署名](ATTRIBUTION.md) · [第三方致谢](THIRD_PARTY_NOTICES.md)

Original software by WYJ0904 — [https://www.thewyj.uk](https://www.thewyj.uk)

[v2.1.0 下载与版本说明](https://github.com/WYJ0904/steam-helper/releases/tag/v2.1.0)。已授予的 [MIT](LICENSE-MIT-HISTORICAL.txt) 权利保持有效。

## 构建与本地运行

V2.1 包含网页、服务端渲染、Worker、D1 结构与迁移、商品目录同步、版本与 DLC 求解器、历史价格记录和回归测试。支持按地区分别核对版本权益，识别启动器下的不同作品，并合并多款游戏的购物清单。内置五款商品示例是历史快照，价格和权益须在购买前向商店核对。

使用 Node.js 24 和 npm。运行 Worker 还需将 Wrangler 4 放在 PATH 中，本次验证使用 4.118.0。进入解压后的根目录，依次运行以下命令。

~~~sh
npm ci
npm test
npm run build
wrangler d1 migrations apply DB --local
node scripts/import-index.mjs --seed=qa/catalog-seed.json --version=demo-1
npm run preview:worker
~~~

打开 [本地首页](http://127.0.0.1:8788/) 和 [健康状态](http://127.0.0.1:8788/api/health)。应看到五个示例，索引版本为 demo-1，在线查询默认关闭。已有目录请勿重新导入示例。开发界面时保留本地 Worker 运行，在另一个终端执行 `npm run dev`，Vite 会将 API 转到 8788 端口。GitHub Release 的 ZIP 已含构建好的 dist，重新构建时可先设置 SITE_ORIGIN 指向自建站点，供生成规范网址和站点地图。

## 数据与自建部署

1. 建立自己的 Worker 和 D1。替换 wrangler.jsonc 中 production 的服务名、DB 名称与 ID、SITE_ORIGIN。仅使用自己的绑定。后端位于 worker，前端组件、地区处理及组合算法位于 src，四个数据库迁移位于 migrations。
2. 需要完整搜索目录时，在服务器环境设置自己的 STEAM_WEB_API_KEY，运行 `node scripts/sync-catalog.mjs games-001.json` 创建快照，再用 `node scripts/import-index.mjs --file=games-001.json --version=games-001` 导入本地 D1。新快照要用新版本号。可用 `--enrich-seed=qa/catalog-seed.json` 补充别名。上游目录、真实用户资料、私有数据库和访问凭证不随包分发。
3. 生产配置模板启用商店查询和每六小时一次的刷新任务。请根据服务条款和资源预算设置 LIVE_STORE_ENABLED 与 triggers。需要 Steam 库存查询时用 `wrangler secret put STEAM_WEB_API_KEY --env production` 配置自己的服务端密钥。本地 Worker 可使用 .dev.vars，变量名见 [.env.example](.env.example)。不得将密钥放进前端变量、Git、日志或静态资源。
4. 在独立环境验证后，使用 `wrangler d1 migrations apply DB --remote --env production` 应用迁移，给导入命令附加 `--remote --env=production` 以写入对应的远程数据库。先备份并核对目标。运行 `wrangler deploy --dry-run --env production` 检查绑定，最后使用 `wrangler deploy --env production` 部署。该 Worker 同时提供 dist 和 API，不要把源码根目录当作静态网站发布。修改版提供网络服务时请将页脚源码入口指向运行版本的完整对应源码，同时保留适用署名。

## 验证范围

`npm test` 执行类型检查、数据校验、生产适配器和本地回归。运行本地 Worker 后，可执行 `npm install --no-save --package-lock=false playwright-core`，将 CHROME_EXE 设为 Chrome 可执行文件路径，QA_BASE_URL 设为 http://127.0.0.1:8788，再运行 `node qa/e2e.local.mjs`。该测试以桌面和移动视口验证离线示例，不下单。

qa/e2e.v* 保留各版的历史断言，部分依赖特定日期的商店状态和目录规模。scripts/audit-large-store.mjs 需显式传入 --fetch 才会获取外部商品样本；后续 replay 与 verify 脚本读取 STEAM_EVIDENCE_DIR 指定的本地证据目录，默认 scripts/snapshots/v21。仅在取得数据使用权限并核对上游请求限制后运行在线校验。

## 维护

当前公开源码按需维护。请先阅读 [贡献说明](CONTRIBUTING.md)，安全问题请[私下报告](SECURITY.md)。
