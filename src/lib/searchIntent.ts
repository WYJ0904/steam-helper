import {
  normalizeCompactKey,
  normalizeSearchKey,
  hasNumericTokenBoundary,
  getPrefixUpperBound,
} from './steamIndex.js';

// Lexical expansions are retrieval hints, never product IDs, grants or prices.
// Keep the literal form first. A translated series can have multiple numbered titles.
const series: [RegExp, string][] = [
  [/^(?:反恐精英|绝对武力|cs(?=2$|go$))/, 'counter-strike'],
  [/^传送门/, 'portal'],
  [/^(?:荒野大镖客|荒野大嫖客|碧血狂杀|rdr(?=\d))/, 'red dead redemption'],
  [/^(?:三国全面战争|全面战争三国|全战三国|三国全战)/, 'total war three kingdoms'],
  [/^(?:黑暗之魂|黑暗灵魂|黑魂)/, 'dark souls'],
  [/^(?:怪物猎人|魔物猎人)/, 'monster hunter'],
  [/^(?:上古卷轴|老滚)/, 'the elder scrolls'],
  [/^(?:辐射|异尘余生)/, 'fallout'],
  [/^恶魔城/, 'castlevania'],
  [/^(?:求生之路|恶灵势力|l4d(?=\d))/, 'left 4 dead'],
  [/^(?:半条命|战栗时空)/, 'half-life'],
  [/^(?:最终幻想|太空战士|ff(?=\d))/, 'final fantasy'],
  [/^(?:极限竞速地平线|地平线|极限竞速地平线版)/, 'forza horizon'],
  [/^战地/, 'battlefield'],
  [/^神界原罪/, 'divinity original sin'],
  [/^(?:使命召唤|决胜时刻|cod(?=$|\d))/, 'call of duty'],
  [/^孤岛惊魂/, 'far cry'],
  [/^古墓丽影/, 'tomb raider'],
  [/^地狱潜者/, 'helldivers'],
  [/^哈迪斯/, 'hades'],
  [/^十字军之王|^王国风云/, 'crusader kings'],
  [/^欧陆风云/, 'europa universalis'],
  [/^(?:生化危机|恶灵古堡|生化|biohazard|re(?=\d))/, 'resident evil'],
  [/^(?:刺客信条|刺客教条)/, "assassin's creed"],
  [/^(?:无主之地|边缘禁地)/, 'borderlands'],
  [/^(?:文明|civ(?=\d))/, 'sid meier’s civilization'],
  [/^(?:钢铁雄心|钢铁之心|hoi(?=\d))/, 'hearts of iron'],
  [/^(?:全面战争|全战)?战锤/, 'total war warhammer'],
  [/^全面战争/, 'total war'],
  [/^(?:模拟人生|模拟市民|sims(?=\d))/, 'the sims'],
  [/^(?:赛博朋克|电驭叛客|cp(?=2077))/, 'cyberpunk'],
  [/^(?:艾尔登法环|老头环)/, 'elden ring'],
  [/^(?:星际大战|星球大战)/, 'star wars'],
  [/^(?:侠盗猎车手|侠盗猎车|gta(?=\d|v|$))/, 'grand theft auto'],
  [/^黑神话悟空/, 'black myth wukong'],
  [/^双人成行/, 'it takes two'],
  [/^空洞骑士/, 'hollow knight'],
  [/^群星$/, 'stellaris'],
  [/^博德之门/, "baldur's gate"],
  [/^帝国时代/, 'age of empires'],
  [/^巫师/, 'the witcher'],
  [/^毁灭战士/, 'doom'],
  [/^杀手世界暗杀/, 'hitman world of assassination'],
  [/^(?:都市|城市)?天际线/, 'cities skylines'],
  [/^(?:欧洲卡车模拟|欧卡|ets(?=2))/, 'euro truck simulator'],
  [/^(?:美国卡车模拟|美卡|ats$)/, 'american truck simulator'],
  [/^(?:雪地奔驰|雪地奔馳)$/, 'snowrunner'],
  [/^(?:收获日|劫薪日)/, 'payday'],
  [/^(?:黎明杀机|dbd$)/, 'dead by daylight'],
];
const variants =
  '決决勝胜獲获馳驰鏢镖競竞輻辐塵尘餘余獄狱潛潜喚唤捲卷雲云歐欧惡恶靈灵機机無无邊边緣缘鋼钢鐵铁號号戰战錘锤爭争條条奧奥賽赛環环頭头爾尔雙双話话騎骑門门滅灭師师國国時时際际試试煉炼顛颠風风傳传龍龙愛爱殺杀線线俠侠車车獵猎陰阴陽阳險险遊游戲戏島岛寶宝夢梦麗丽闇暗軍军電电馭驭賊贼絕绝動动慾欲陸陆華华歸归來来復复製制擬拟體体與与湊凑劍剑聖圣極极終终異异紀纪劃划啟启羅罗廣广長长遠远達达員员繪绘隻只後后'.match(
    /../gu,
  )!;
const fold = new Map(variants.map((pair) => [pair[0], pair[1]]));
const roman = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
const simplify = (s: string) => Array.from(s, (c) => fold.get(c) ?? c).join('');
function key(text: string) {
  const t = simplify(
    text
      .replace(/[™®©℠]/gu, ' ')
      .normalize('NFKC')
      .toLowerCase(),
  );
  return normalizeCompactKey(
    t.replace(/\b(?:i{1,3}|iv|vi{0,3}|ix|x)\b/g, (s, i) => (i > 0 ? String(roman.indexOf(s)) : s)),
  );
}

export function searchIntent(raw: string) {
  const literal = normalizeSearchKey(raw.replace(/[™®©℠]/gu, ' '));
  const simple = simplify(literal);
  const original = /(原版|旧版|經典版|经典版|\boriginal\b)/i.test(simple);
  const remake = /(重制版?|重製版?|\bremake\b)/i.test(simple);
  const stem = key(simple.replace(/(?:原版|旧版|經典版|经典版|重制版?|\boriginal\b|\bremake\b)$/i, '').trim());
  let translated = '';
  for (const [pattern, name] of series) {
    if (!pattern.test(stem)) continue;
    const rest = stem.replace(pattern, '').replace(
      /^(奥德赛|起源|英灵殿|黑旗|大革命|枭雄|永恒|丝之歌)$/,
      (s) =>
        (
          ({
            奥德赛: 'odyssey',
            起源: 'origins',
            英灵殿: 'valhalla',
            黑旗: 'black flag',
            大革命: 'unity',
            枭雄: 'syndicate',
            永恒: 'eternal',
            丝之歌: 'silksong',
          }) as Record<string, string>
        )[s],
    );
    translated = (name + ' ' + rest).trim();
    break;
  }
  const forms = [...new Set([literal, simple, translated, stem].filter(Boolean))];
  const keys = [...new Set(forms.map(key).filter(Boolean))];
  const tokens = (translated || simple).match(/[\p{L}\d]+/gu) ?? [];
  const anchors = tokens.filter((x) => x.length >= 3).sort((a, b) => b.length - a.length);
  // Split long joined words and search both sides of a possible typo.
  if (anchors[0]?.length >= 6) {
    const token = anchors[0];
    anchors.push(token.slice(0, Math.floor(token.length / 2)), token.slice(-Math.floor(token.length / 2)));
  }
  return { forms, keys, original, remake, translated, anchors: [...new Set(anchors)] };
}

// One insertion, deletion, substitution or adjacent transposition. Never autocorrect a sequel number.
function near(a: string, b: string) {
  if (
    Math.min(a.length, b.length) < 4 ||
    Math.abs(a.length - b.length) > 1 ||
    a.match(/\d+/g)?.join('/') !== b.match(/\d+/g)?.join('/')
  )
    return false;
  if (a.length > b.length) return near(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}

export function scoreTitle(intent: ReturnType<typeof searchIntent>, title: string) {
  const t = key(title);
  const literal = normalizeCompactKey(simplify(title));
  if (!t) return 0;
  // Some listings contain two official names. A whole language segment is
  // stronger evidence than a prefix of another product or its demo.
  const languages =
    /\p{Script=Han}/u.test(title) && /[a-z]/i.test(title)
      ? title
          .split(/(?<=\p{Script=Han})[\s|·:：\-]+(?=[a-z])|(?<=[a-z0-9])[\s|·:：\-]+(?=\p{Script=Han})/iu)
          .map(key)
      : [];
  const dated = /\b(?:19|20)\d{2}\b/.test(title);
  let best = 0;
  for (const q of intent.keys) {
    let score =
      t === q || literal === q
        ? 900
        : t.includes(q) &&
            (hasNumericTokenBoundary(t, q) || (dated && key(title.replace(/\b(?:19|20)\d{2}\b/g, '')) === q))
          ? (t.startsWith(q) ? 720 : 630) - Math.min(t.length - q.length, 90)
          : near(q, t)
            ? 560
            : 0;
    if (!t.startsWith(q) && languages.includes(q)) score = Math.max(score, 860);
    if (!score) continue;
    if (/\bdemo\b|试玩版|試玩版/i.test(title) && !/demo|试玩版/.test(q)) score -= 220;
    if (/\bvr\b/i.test(title) && !q.includes('vr')) score -= 130;
    if (/\bretired\b/i.test(title) && !q.includes('retired') && !intent.original) score -= 180;
    if (intent.original) score += dated || /original|classic|原版/i.test(title) ? 300 : -150;
    if (intent.remake) score += dated ? -200 : 40;
    best = Math.max(best, score);
  }
  return best;
}

/** A compact title may start with initials, punctuation or one-letter
 * words. Seek only existing (version, name_norm) ranges, never the whole
 * catalog. GLOB is bound and receives only letters and digits plus our *.
 */
export function compactTitleQuery(version: string, key: string) {
  const letters = Array.from(key);
  if (letters.length < 3 || letters.length > 72 || !/^[\p{L}\d]+$/u.test(key)) return null;
  const first = letters[0],
    two = letters.slice(0, 2).join(''),
    three = letters.slice(0, 3).join('');
  const ideograph = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(first);
  const bounds = (
    ideograph
      ? [first, '《' + two, '[' + two]
      : [
          three,
          two + ' ',
          two + ':',
          two + '-',
          two + '.',
          first + ' ',
          first + '.',
          first + '-',
          first + ':',
          first + '!',
          '[' + two,
          '/' + two,
          '《' + two,
          '(' + two,
        ]
  ).map((s) => [s, getPrefixUpperBound(s)!]);
  // D1 bounds each GLOB argument at 50 UTF-8 bytes. Keep all the
  // letters as ordered chunks. scoreTitle verifies the full spelling.
  const patterns: string[] = [];
  let pattern = '*',
    bytes = 1;
  for (const ch of letters) {
    const cp = ch.codePointAt(0)!;
    const size = 1 + (cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4);
    if (bytes + size > 50) {
      patterns.push(pattern);
      pattern = '*';
      bytes = 1;
    }
    pattern += ch + '*';
    bytes += size;
  }
  patterns.push(pattern);
  return {
    sql:
      'WITH starts(lo,hi) AS (VALUES ' +
      bounds.map(() => '(?,?)').join(',') +
      ') ' +
      'SELECT appid,name,name_zh,aliases,app_type,release_year,status FROM starts CROSS JOIN catalog_apps ' +
      'WHERE version=? AND name_norm>=lo AND name_norm<hi' +
      ' AND name_norm GLOB ?'.repeat(patterns.length) +
      ' LIMIT 32',
    params: [...bounds.flat(), version, ...patterns],
  };
}
