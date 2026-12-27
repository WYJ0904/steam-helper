# 素材、字体与规范来源声明

## 1. 设计规范

- **来源**：`VoltAgent/awesome-design-md`（`design-md/playstation/DESIGN.md`）
- **锁定提交**：`990a5dcc995de6690a4af28ad65c2cad0b2eb475`
- **Git Blob**：`247ec9c13a37f137cfe606496211094a6b37f1ae`
- **许可证**：MIT License，完整文本保留于仓库根目录 `LICENSE-VoltAgent.txt`。
- **说明**：本项目仅采纳其黑白蓝章节节奏、字号字重阶梯、圆角、间距与色板原则；不使用 Sony / PlayStation 标志、主机图、手柄图形或专有文案。

## 2. 字体

- 未获 PlayStation SST 授权，不嵌入、不盗用任何专有字体文件。
- 使用系统回退字体栈：`Helvetica, Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`。
- 价格数字启用 `font-variant-numeric: tabular-nums lining-nums`，确保币种与小数位竖直对齐。

## 3. 游戏封面与商店链接数据

本站点不将任何第三方受版权保护的游戏图片打包进构建产物或代码仓库，仅在页面渲染时按需引用 Steam 商店公开 API 返回的官方宣传头图 URL，并保留明确加载失败回退（自有中性矢量底色与标题文字）。

| AppID | 游戏 | 图片 URL（Steam 公开 CDN） | 版权归属 | 来源核验 |
|---|---|---|---|---|
| 2050650 | Resident Evil 4 | `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2050650/header.jpg?t=1772502922` | Capcom Co., Ltd. | `store.steampowered.com/api/appdetails?appids=2050650` (2026-12-27) |
| 1196590 | Resident Evil Village | `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1196590/header.jpg?t=1776927117` | Capcom Co., Ltd. | `store.steampowered.com/api/appdetails?appids=1196590` (2026-12-27) |
| 1091500 | 赛博朋克 2077 | `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1091500/4e88035f3a75e69e0ef2005fc611a7fafcb227e1/header_schinese.jpg?t=1794474878` | CD PROJEKT RED | `store.steampowered.com/api/appdetails?appids=1091500` (2026-12-27) |
| 750920 | Shadow of the Tomb Raider: Definitive Edition | `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/750920/86f9744a410121ff869cc19f63aa9e3dfcf54b8d/header_alt_assets_0.jpg?t=1792675045` | Crystal Dynamics / Eidos-Montréal | `store.steampowered.com/api/appdetails?appids=750920` (2026-12-27) |
| 412020 | 地铁：离乡 | `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/412020/header.jpg?t=1796835825` | 4A Games / Deep Silver | `store.steampowered.com/api/appdetails?appids=412020` (2026-12-27) |

## 4. 使用条件与限制

- 以上图片仅用于指代与识别对应的 Steam 游戏商品（附明确 Steam 商店直达链接），不修改、不伪造官方封面。
- 若浏览器环境无法访问 Steam CDN，页面自动回退为中性深色卡片并显示游戏名与 AppID。
- 本项目与 Valve、Steam、Capcom、CD PROJEKT RED、Crystal Dynamics、4A Games、Sony 或 PlayStation 均无任何官方关联或授权关系。
