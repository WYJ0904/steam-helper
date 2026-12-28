// Generate an offline, navigable evidence index only when the complete
// acceptance set is present. All prices are from the actual run.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { cases } from './large-store-cases.mjs';
const dest = process.env.AUDIT_RESULT_DIR;
assert(dest && process.env.ACCEPTANCE_STAGE, 'Set AUDIT_RESULT_DIR and ACCEPTANCE_STAGE');
const get = (k) => JSON.parse(fs.readFileSync(path.join(dest, k + '.json'), 'utf8'));
const stage = process.env.ACCEPTANCE_STAGE;
const esc = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const money = (n) => '¥' + (n / 100).toFixed(2);
const source = (id) => 'https://store.steampowered.com/app/' + id + '/?cc=cn&l=schinese';
const qa = get('browser-report'),
  products = get('products'),
  plans = get('plans'),
  diff = get('comparison/checks'),
  joint = get('joint'),
  extra = get('joint-extra'),
  life = get('lifecycle/checks'),
  flows = get('flows/flow'),
  colors = get('controls/checks');
assert.deepEqual(products.totals.exceptions, []);
assert.equal(plans.totals.discrepancies, 0);
assert.equal(qa.totals.passed, 2 * cases.length);
assert.equal(diff.results.length, 2 * cases.length);
assert.deepEqual(diff.errors, []);
assert.deepEqual(life.errors, []);
assert(life.results.length >= 11 && colors.length >= 32);
assert.equal(joint.length, 12);
assert(joint.every((r) => r.actual === r.expected && r.exhaustive));
assert.equal(extra.sharedChecks.length, 4);
assert.equal(extra.quoteChecks.length, 2);
assert.equal(flows.filter((r) => r.viewport).length, 6);
const caption = [
  [
    '使命召唤',
    '6 部作品，按《现代战争 4》报价',
    '19 件包含 12 个战队包和 7 个带消耗品的非点数礼包。升级包须先拥有同平台标准版。赛季、点数及冲突项单列。',
  ],
  [
    '模拟人生 4',
    '免费本体与数位豪华升级',
    '原始清单有 1 个重复编号。EA Play 会员权益不可视为永久买断。零标价的捆绑奖励不单独出售。',
  ],
  [
    '欧陆风云 4',
    '本体、Starter、Ultimate',
    '4 项已并入本体。固定套餐不会抵扣已购项，入门版可能低于单买本体。订阅单列。',
  ],
  [
    '群星',
    '周年版、完整包、第 10 季',
    '第 10 季列明 5 项。两项未发行内容不计入门槛。仅附赠的肖像不会被当成单独免费商品。',
  ],
  ['十字军之王 3', '新玩家版、合集、第五章', '第五章覆盖 4 项。赠品不能反向解锁通行证。订阅按期收费。'],
  [
    '城市：天际线',
    '入门豪华版、升级与合集',
    '电台不当作玩法。包含可放置建筑的升级包计入玩法。Plus 与普通 SKU 分别报价。',
  ],
  [
    'PAYDAY 2',
    '本体和 4 个合集',
    'Infamous Collection 的 74 项均不含本体。角色包 h3h3 的中文版本要求与英文资料不一致。保留价格，不保证普通本体可玩。',
  ],
  [
    '欧洲卡车模拟 2',
    '标准版及 4 个套装',
    '跨作 DLC 套餐须同时有相应本体。轮胎装备与涂装分开，未开售的地图不收费。',
  ],
  [
    '雪地奔驰',
    '周年版、五周年套装与五张年票',
    '第 5 年季票有一项仅套装明细公开的授权，未计入 DLC 门槛。可同时选择多张年票。',
  ],
  [
    '黎明杀机',
    '黄金版与其他版本',
    '三个更新自动随本体获得。可玩目标去重同一角色。单独原声无需本体，已拥有部分的固定捆绑包受限。',
  ],
  [
    '美国卡车模拟',
    '标准版、四个等级和 Route 66',
    '跨作 DLC 需相应本体。装备计入玩法，纯涂装另计。未发售商品不计入门槛。',
  ],
];
const shotNames = {
  search: '搜索结果',
  works: '作品选择',
  catalog: '版本与完整 DLC 清单',
  'catalog-top': '清单首屏',
  none: '未购 · 剧情',
  'none-all': '未购 · 全部可购',
  base: '已有本体',
  partial: '部分已购',
  advanced: '版本或季票已购',
  vault: '金库版',
  upgrade: '金库升级',
};
const rows = [];
const details = [];
const checkImage = (rel) => {
  const size = fs.statSync(path.join(dest, rel)).size;
  assert(size > 1000, 'empty screenshot ' + rel);
  const data = fs.readFileSync(path.join(dest, rel));
  assert.equal(data.subarray(1, 4).toString(), 'PNG');
  return rel;
};
for (const [index, c] of cases.entries()) {
  const [name, versions, note] = caption[index];
  const id = c.id;
  const g = get('responses/' + id).game;
  const record = g.storeScope.titles?.find((t) => t.appId === 4435490) ?? g;
  const price = products.summaries.find((r) => r.id === id);
  const checks = plans.results.filter((r) => r.id === id);
  const spec = checks.find((t) => t.appId === record.appId);
  const premium = record.offers.find((o) => o.id === spec.premium);
  assert(price.strict >= 15 && premium && checks.length);
  const n = checks.reduce((v, r) => v + r.scenarios.length, 0);
  const total = (label, goal = 'all_dlc') =>
    money(spec.scenarios.find((r) => r.label === label && r.goal === goal).total);
  const state = ['none', 'base', 'partial', 'advanced'].map((k) => total(k));
  const targets = ['story', 'playable', 'all_dlc'].map((k) => total('none', k));
  const partial = record.entitlements.find((e) => e.id === spec.partial);
  assert(partial);
  const evidence = [];
  for (const mode of ['desktop', 'mobile']) {
    const row = qa.report.find((r) => r.id === id && r.mode === mode);
    const cmp = diff.results.find((r) => r.id === id && r.mode === mode);
    assert(row.passed && row.verified === price.strict && row.priceLinks > 0 && !row.issues.length);
    assert(cmp && !cmp.error && cmp.editions >= 2);
    for (const required of ['search', 'catalog', 'none', 'base', 'partial', 'advanced'])
      assert(row.shots.includes(required));
    const links = row.shots
      .map(
        (k) =>
          '<a href="' + checkImage(id + '/' + mode + '/' + k + '.png') + '">' + esc(shotNames[k] ?? k) + '</a>',
      )
      .join(' ');
    evidence.push(
      '<div class="links"><b>' +
        (mode === 'desktop' ? '桌面' : '移动') +
        '</b> ' +
        links +
        ' <a href="' +
        checkImage('comparison/' + id + '-' + mode + '.png') +
        '">版本对比</a></div>',
    );
  }
  const attrs = [
    name,
    id,
    price.strict + ' / ' + price.listed,
    versions,
    price.positive + ' 个有价商品',
    state.slice(1).join(' / '),
    targets.join(' / ') + '，复算 ' + n + ' 组',
    note + ' 动态 ' + price.complete + ' 个，固定同购 ' + price.together + ' 个。',
    '桌面与移动均通过',
    '公开范围通过',
  ];
  rows.push(attrs);
  const scenarios = spec.scenarios
    .map(
      (s) =>
        '<tr><td>' +
        esc(s.label) +
        '</td><td>' +
        esc(s.goal) +
        '</td><td>' +
        s.targets +
        '</td><td>' +
        s.steps.length +
        '</td><td>' +
        money(s.total) +
        '</td><td>' +
        esc(s.certificate) +
        '</td></tr>',
    )
    .join('');
  details.push(
    '<section id="app-' +
      id +
      '"><h2>' +
      esc(name) +
      ' <a href="' +
      source(id) +
      '">Steam ↗</a></h2><p>严格计入 ' +
      price.strict +
      ' 项，Steam 目录去重后 ' +
      price.listed +
      ' 项，另从套装补查 ' +
      price.linked +
      ' 项。' +
      esc(note) +
      '</p><p>部分已购样例为本体加 ' +
      esc(partial.nameZh) +
      '。高级预设为本体及 ' +
      esc(premium.nameZh) +
      ' 中的权益。</p>' +
      evidence.join('') +
      '<details><summary>查看该作品复算记录</summary><div class="scroll"><table><thead><tr><th>持有状态</th><th>目标</th><th>目标数</th><th>购买步骤</th><th>总额</th><th>独立结果</th></tr></thead><tbody>' +
      scenarios +
      '</tbody></table></div></details></section>',
  );
}
const headers = [
  '游戏',
  'AppID',
  'DLC 数量',
  '版本识别',
  '官方价格对照',
  '已购权益',
  '求解结果',
  '特殊限制',
  '浏览器验收',
  '最终状态',
];
const csv = [headers, ...rows]
  .map((row) => row.map((x) => '"' + String(x).replaceAll('"', '""') + '"').join(','))
  .join('\r\n');
fs.writeFileSync(path.join(dest, '验收表.csv'), '\ufeff' + csv + '\r\n');
const verified = products.summaries.reduce((n, g) => n + g.strict, 0);
const summary =
  stage +
  '。' +
  rows.length +
  ' 款游戏或启动器，' +
  verified +
  ' 项达到严格口径的 DLC。' +
  products.totals.unique +
  ' 个去重入口中有 ' +
  products.totals.charged +
  ' 个非零报价、' +
  products.totals.free +
  ' 个单独免费许可，其余为会员条件。核对 ' +
  products.totals.lines +
  ' 个套装明细行和 ' +
  products.totals.refsMatched +
  ' 个应用级展示价。';
const boundary =
  '仅按当次 Steam 中国区公开数据及选定的权益范围复算。动态包是参考价，未登录、付款、激活或验证账号专属资格。独立模型核对已建模的价格、顺序、资格与覆盖，不能证明全库或所有剧情分类正确。';
const scenariosText =
  'DLC 数量按严格计入 / 商店去重列出。已购权益栏为已有本体 / 本体及部分 DLC / 本体及高级版或季票时，补齐全部可购内容的余款。求解结果为未购买时的剧情 / 全部可玩 / 全部可购三种总额。未列出剧情扩展时，剧情目标只算本体。《使命召唤》按《现代战争 4》列价，其他代分别复算。';
const counts =
  '共 ' +
  plans.totals.checked +
  ' 组单作、' +
  joint.length +
  ' 组联合清单与独立求解一致。另逐步回放 ' +
  plans.totals.replayedAlternatives +
  ' 个备选。浏览器实测 ' +
  qa.totals.scenarios +
  ' 次方案状态，核对 ' +
  qa.totals.catalogLinkChecks +
  ' 次商品入口编号、显示价及目的地址，含重复展示。移动端使用 Chromium 触控视口。';
const extraEvidence = [];
const extraLinks = [];
const has = (file) => fs.existsSync(path.join(dest, file));
if (has('additional.json')) {
  const held = get('additional');
  assert.deepEqual(held.issues, []);
  assert(held.rows.length > 0 && held.rows.every((x) => x.total === x.expected));
  extraEvidence.push(
    '另做两轮持有清单抽样，共 ' + held.rows.length + ' 次比对一致。沿用相同商品样本，不计作新增游戏。',
  );
  extraLinks.push(['additional.json', '追加抽查']);
}
if (has('regions/browser.json') && has('regions/verification.json')) {
  const market = get('regions/browser'),
    check = get('regions/verification');
  assert.deepEqual(market.failures, []);
  assert.deepEqual(check.failures, []);
  assert.equal(market.logs.length, 14);
  assert.equal(check.switches, 42);
  extraEvidence.push(
    '《现代战争 4》和《黎明杀机》另测 7 个商店地区，逐项核对 ' +
      check.products +
      ' 个地区报价、' +
      check.scenarios +
      ' 个场景，含 ' +
      check.switches +
      ' 个跨区切换方向。欧元区使用德国商店。',
  );
  extraLinks.push(
    ['regions/browser.json', '七区对照'],
    ['regions/verification.json', '地区验证'],
    ['regions/JP-4435490.png', '日区升级截图'],
  );
}
if (has('performance.json')) {
  const p = get('performance');
  extraEvidence.push(
    '发布前后相同 ' +
      p.after.matchedDetails.n +
      ' 款游戏未命中缓存时，详情接口中位耗时由 ' +
      p.before.matchedDetails.p50 +
      ' 毫秒变为 ' +
      p.after.matchedDetails.p50 +
      ' 毫秒。新版一次核对更多内容，旧版部分数据需异步补载。缓存命中 ' +
      p.warm.allDetails.n +
      ' 款，中位 ' +
      p.warm.allDetails.p50 +
      ' 毫秒。数据来自短时探测。',
  );
  extraLinks.push(['performance.json', '网络计时']);
}
const md = [
  '# Steam 选购助手 V2.1 复杂游戏验收表',
  '',
  summary,
  '',
  counts,
  '',
  ...extraEvidence.map((s) => s + '\n'),
  scenariosText,
  '',
  boundary,
  '',
  '| ' + headers.join(' | ') + ' |',
  '|' + headers.map(() => '---').join('|') + '|',
  ...rows.map(
    ([name, id, ...fields]) => '| [' + name + '](' + source(id) + ') | ' + [id, ...fields].join(' | ') + ' |',
  ),
  '',
].join('\n');
fs.writeFileSync(path.join(dest, '验收表.md'), md);
const links = [
  ...extraLinks,
  ['验收表.csv', '验收表 CSV'],
  ['dlc.csv', '逐项 DLC 与剔除理由'],
  ['offers.csv', '逐项价格及权益'],
  ['plans.json', '购买步骤及独立解'],
  ['joint.json', '跨作清单'],
  ['joint-extra.json', '共用权益和手填价'],
  ['browser-report.json', '双端操作记录'],
  ['products.json', '商品核验'],
  ['comparison/checks.json', '版本比较'],
  ['controls/checks.json', '按钮颜色'],
  ['lifecycle/checks.json', '收藏与分享'],
  ['flows/flow.json', '实际跳转与合购'],
]
  .map(([file, link]) => '<a href="' + file + '">' + link + '</a>')
  .join(' ');
const sheet = rows
  .map(
    ([name, id, ...cols]) =>
      '<tr><th><a href="#app-' +
      id +
      '">' +
      esc(name) +
      '</a></th>' +
      [id, ...cols].map((c, i) => '<td data-key="' + headers[i + 1] + '">' + esc(c) + '</td>').join('') +
      '</tr>',
  )
  .join('');
const html =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Steam V2.1 · 复杂游戏验收</title><style>' +
  'body{max-width:1480px;margin:auto;padding:26px 4%;font:16px/1.65 "Microsoft YaHei",Arial,sans-serif;color:#141619}h1,h2{font-weight:550;line-height:1.35}h1{font-size:clamp(24px,4vw,38px)}p{max-width:90ch}a{color:#005da6;text-underline-offset:3px}h2 a{font-size:15px}section{padding:24px 0;border-top:1px solid #ccc}.scroll{overflow:auto;margin:20px 0}table{border-collapse:collapse;text-align:left;font-size:14px;line-height:1.6;width:100%}thead th{background:#17191b;color:white}td,th{min-width:5.5em;vertical-align:top;border-bottom:1px solid #ddd;padding:12px}tbody tr:nth-child(even){background:#f6f7fa}td:nth-child(8){min-width:15em}td:nth-child(6),td:nth-child(7){min-width:9em;font-variant-numeric:tabular-nums}.links{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin:10px 0}.links a{background:#e6e6e6;color:black;display:inline-flex;min-height:44px;align-items:center;border-radius:32px;padding:0 15px;text-decoration:none;font-size:14px}.links a:hover{text-decoration:underline}summary{cursor:pointer;padding:8px 0}small{font-size:14px;color:#50545b}@media(max-width:1100px){.games,.games tbody,.games tr,.games th{display:block}.games thead{display:none}.games tr{padding:14px;margin-bottom:1rem;border:1px solid #ddd;border-radius:8px}.games tbody th{font-size:18px}.games td{display:grid;min-width:0;grid-template-columns:7em 1fr;gap:8px;padding:8px 4px}.games td:before{content:attr(data-key);color:#53565b}.games td:last-child{border:none}}</style>' +
  '<h1>Steam V2.1 · 复杂游戏验收</h1><p>' +
  esc(summary) +
  '</p><p>' +
  esc(counts) +
  extraEvidence.map((s) => '</p><p>' + esc(s)).join('') +
  '</p><p>' +
  esc(boundary) +
  '</p><div class="links">' +
  links +
  '</div><h2>逐款对照</h2><small>' +
  esc(scenariosText) +
  '</small><div class="scroll"><table class="games"><thead><tr>' +
  headers.map((s) => '<th>' + esc(s) + '</th>').join('') +
  '</tr></thead><tbody>' +
  sheet +
  '</tbody></table></div><h2>浏览器截图及复算明细</h2>' +
  details.join('') +
  '</html>';
fs.writeFileSync(path.join(dest, '验收报告.html'), html);
console.log(summary, counts);
