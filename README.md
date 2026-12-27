# Steam 版本与 DLC 选购助手 1.3.2

按已拥有的内容和目标 DLC 比较可购买的版本与组合。

Compare Steam editions and DLC bundles against an existing library.

[官网](https://steam.thewyj.uk/) · [GitHub](https://github.com/WYJ0904/steam-helper) · [MIT](LICENSE) · [第三方致谢](THIRD_PARTY_NOTICES.md)

## 使用与验证

Node.js 24。执行 `npm ci`、`npm test`、`npm run build`，使用 `npm run dev` 预览。可选浏览器测试需要 playwright-core 和 CHROME_EXE。

求解器在 src/solver，商品样例在 src/data，服务端在 worker。价格是特定地区的历史快照，购买前请在商店复核。

自建时请使用独立的 Worker 与 D1，替换 wrangler.jsonc 占位符并按顺序应用 migrations 中的 SQL。先运行 `wrangler dev --local`。确认来源域名、绑定和权限后用 `wrangler deploy --env production` 发布自己的实例。实时查询默认关闭，密钥通过服务商的 Secret 管理。

## 维护

当前公开源码按需维护。请先阅读 [贡献说明](CONTRIBUTING.md)，安全问题请[私下报告](SECURITY.md)。
