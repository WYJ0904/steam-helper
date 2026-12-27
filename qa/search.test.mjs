import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { searchGames, matchCuratedGame } from '../dist-qa/lib/search.js';
import {
  buildCatalogExactQuery,
  buildCatalogSubstringQuery,
  buildCatalogPrefixQuery,
  escapeSqlLike,
  getPrefixUpperBound,
  hasNumericTokenBoundary,
  normalizeCompactKey,
  normalizeSearchKey,
  resolveInput,
} from '../dist-qa/lib/steamIndex.js';

test('versioned trigram lookup preserves literal phrases, aliases and short-query fallback', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE catalog_apps(version,name,name_norm,name_zh,aliases,appid,app_type,release_year,status);
      CREATE VIRTUAL TABLE catalog_fts USING fts5(version UNINDEXED,appid UNINDEXED,name_norm,name_zh,aliases,tokenize='trigram');
      INSERT INTO catalog_apps VALUES('current','abc','abc "test"','游戏名','a%b',1,'game',2026,'ok'),
        ('old','abc','abc "test"','游戏名','a%b',2,'game',2026,'ok');
      INSERT INTO catalog_fts SELECT version,appid,name_norm,name_zh,aliases FROM catalog_apps;`);
    const search = (value, ready = 'current') => {
      const q = buildCatalogSubstringQuery('current', ready, value, 10);
      assert.equal(q.sql.includes('MATCH'), ready === 'current' && Array.from(value).length >= 3);
      return db.prepare(q.sql).all(...q.params).map(r => r.appid);
    };
    for (const term of ['abc', '"test"', '游戏名', '游戏', 'a%b', '%']) assert.deepEqual(search(term), [1]);
    assert.deepEqual(search('abc OR test'), []);
    assert.deepEqual(search('abc', 'old'), [1]);
  } finally { db.close(); }
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadCuratedGames() {
  const gamesDir = path.join(rootDir, 'src', 'data', 'games');
  return fs
    .readdirSync(gamesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(gamesDir, f), 'utf8')));
}

test('search normalization helpers handle fullwidth, punctuation, whitespace, numeric boundaries, and SQL LIKE escaping', () => {
  assert.equal(normalizeSearchKey('  ＲＥ４  '), 're4');
  assert.equal(normalizeCompactKey('赛博朋克 2077'), '赛博朋克2077');
  assert.equal(normalizeCompactKey('地铁：离乡'), '地铁离乡');
  assert.equal(normalizeCompactKey('地铁:离乡'), '地铁离乡');
  assert.equal(normalizeCompactKey("Sam's Story"), 'samsstory');
  assert.equal(normalizeCompactKey('Sam’s Story'), 'samsstory');
  assert.equal(normalizeCompactKey('??? --- ™®'), '');
  assert.equal(normalizeCompactKey('™'), '');
  assert.equal(normalizeCompactKey('℠®©'), '');
  // Must NOT delete normal English TM (positive + negative contrast)
  assert.equal(normalizeCompactKey('TMNT'), 'tmnt');
  assert.equal(normalizeCompactKey('Game TM'), 'gametm');
  assert.equal(normalizeCompactKey('ＴＭＮＴ'), 'tmnt');
  assert.equal(normalizeCompactKey('BioShock™: The Collection'), 'bioshockthecollection');
  assert.equal(normalizeCompactKey('HADES™'), 'hades');
  // normalizeSearchKey must stay aligned with scripts/import-index.mjs norm() (NFKC lowercase collapsed)
  assert.equal(normalizeSearchKey('BioShock™: The Collection'), 'bioshocktm: the collection');
  assert.equal(normalizeSearchKey('TMNT: Shredder’s Revenge'), 'tmnt: shredder’s revenge');

  assert.equal(hasNumericTokenBoundary('生化危机4 重制版', '4'), true);
  assert.equal(hasNumericTokenBoundary('生化危机40', '4'), false);
  assert.equal(hasNumericTokenBoundary('re4r', 're4'), true);
  assert.equal(hasNumericTokenBoundary('赛博朋克2077', '2'), false);
  assert.equal(hasNumericTokenBoundary('赛博朋克2077', '2077'), true);
  assert.equal(hasNumericTokenBoundary('赛博朋克2077', '207'), false);

  assert.equal(escapeSqlLike('100%_test\\game'), '100\\%\\_test\\\\game');
});

test('resolveInput accepts fullwidth digit AppIDs without relaxing URL SSRF checks', () => {
  assert.deepEqual(resolveInput('２０５０６５０'), { kind: 'app', id: 2050650 });
  assert.deepEqual(resolveInput('  ２０７７  '), { kind: 'app', id: 2077 });
  assert.equal(resolveInput('０'), null);
  assert.equal(resolveInput('https://evil.example/app/2050650/'), null);
  assert.equal(resolveInput('https://store.steampowered.com:8443/app/2050650/'), null);
});

test('searchGames handles Chinese/English names, symbols, spacing, fullwidth, existing aliases, and numeric alias fallback', () => {
  const games = loadCuratedGames();

  // Punctuation / spacing variants
  assert.equal(searchGames(games, '赛博朋克2077')[0]?.game.appId, 1091500);
  assert.equal(searchGames(games, '赛博朋克   2077')[0]?.game.appId, 1091500);
  assert.equal(searchGames(games, '生化危机 4')[0]?.game.appId, 2050650);
  assert.equal(searchGames(games, '生化危机 8')[0]?.game.appId, 1196590);
  assert.equal(searchGames(games, '地铁:离乡')[0]?.game.appId, 412020);
  assert.equal(searchGames(games, '地铁　离乡')[0]?.game.appId, 412020);
  assert.equal(searchGames(games, '地铁-离乡')[0]?.game.appId, 412020);
  assert.equal(searchGames(games, '古墓丽影: 暗影')[0]?.game.appId, 750920);
  assert.equal(searchGames(games, 'Sam’s Story')[0]?.game.appId, 412020);

  // Fullwidth / halfwidth and mixed case
  assert.equal(searchGames(games, 'ＲＥ４')[0]?.game.appId, 2050650);
  assert.equal(searchGames(games, 'ｒｅ８')[0]?.game.appId, 1196590);
  assert.equal(searchGames(games, '生化危机４')[0]?.game.appId, 2050650);
  assert.equal(searchGames(games, 'ＳＯＴＴＲ')[0]?.game.appId, 750920);

  // Existing aliases (incl. regional/traditional-like alias 地铁离去)
  assert.equal(searchGames(games, '地铁离去')[0]?.game.appId, 412020);
  assert.equal(searchGames(games, 'BIOHAZARD 4')[0]?.game.appId, 2050650);

  // Pure numeric alias ("2077") MUST find Cyberpunk 2077 instead of returning []
  assert.equal(searchGames(games, '2077')[0]?.game.appId, 1091500);
  assert.equal(searchGames(games, '２０７７')[0]?.game.appId, 1091500);

  // Exact Steam AppID URL / pure AppID
  assert.equal(searchGames(games, '2050650')[0]?.game.appId, 2050650);
  assert.equal(searchGames(games, 'https://store.steampowered.com/app/412020/')[0]?.game.appId, 412020);

  // Short queries, whitespace-only, pure symbols, and no match
  assert.equal(searchGames(games, '   ').length, games.length);
  assert.deepEqual(searchGames(games, '???'), []);
  assert.deepEqual(searchGames(games, '---'), []);
  assert.deepEqual(searchGames(games, ':'), []);
  assert.deepEqual(searchGames(games, '不存在的游戏xyz999'), []);
  assert.deepEqual(searchGames(games, 'https://evil.example/app/2050650/'), []);
});

test('searchGames ranks numeric sequel boundaries above partial-number matches and prefers base AppID over cross-game entitlement', () => {
  const mkGame = (appId, nameZh, nameEn, aliases = [], entitlements = []) => ({
    appId,
    slug: `g-${appId}`,
    nameZh,
    nameEn,
    aliases,
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2020-01-01',
    shortSummary: 'Test',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/header.jpg',
    imageAttribution: 'Test',
    storeUrl: `https://store.steampowered.com/app/${appId}/`,
    catalogVerifiedAt: '2026-12-26T00:00:00Z',
    supportedRegions: ['CN'],
    baseEntitlementId: `app/${appId}`,
    caveats: [],
    entitlements,
    offers: [],
  });

  const synth = [
    mkGame(100, '测试作品 20', 'Test Title 20'),
    mkGame(200, '测试作品 2', 'Test Title 2'),
    mkGame(300, '合成合集', 'Synthetic Bundle Game', [], [{ appId: 200, nameZh: '测试作品 2', nameEn: 'Test Title 2' }]),
  ];

  // Put bundle game BEFORE base game to prove direct base AppID beats entitlement reference
  const byId = searchGames([synth[2], synth[0], synth[1]], '200');
  assert.equal(byId[0]?.game.appId, 200);
  assert.equal(byId[0]?.score, 1000);

  // "测试作品 2" exact match beats prefix "测试作品 20"
  const exactSequel = searchGames(synth, '测试作品 2');
  assert.equal(exactSequel[0]?.game.appId, 200);
  assert.equal(exactSequel[1]?.game.appId, 100);
  assert.ok(exactSequel[0].score > exactSequel[1].score);

  // Boundary check: "2" in "测试作品 2" outranks "2" inside "测试作品 20"
  const m2 = matchCuratedGame(synth[1], '2');
  const m20 = matchCuratedGame(synth[0], '2');
  assert.ok(m2 && m20);
  assert.ok(m2.score > m20.score);
});

test('getPrefixUpperBound and catalog SQL builders match SQLite BINARY index ranges', () => {
  // ASCII prefix
  const uAscii = getPrefixUpperBound('cyber');
  assert.equal(uAscii, 'cybes');
  assert.ok('cyber' >= 'cyber' && 'cyber' < uAscii);
  assert.ok('cyberpunk 2077' >= 'cyber' && 'cyberpunk 2077' < uAscii);
  assert.ok(!('cybes' < uAscii));

  // Chinese prefix
  const pZh = '赛博朋克';
  const uZh = getPrefixUpperBound(pZh);
  assert.ok(uZh !== null);
  assert.equal(uZh.codePointAt(uZh.length - 1), pZh.codePointAt(pZh.length - 1) + 1);
  assert.ok('赛博朋克' >= pZh && '赛博朋克' < uZh);
  assert.ok('赛博朋克 2077' >= pZh && '赛博朋克 2077' < uZh);
  assert.ok(!(uZh < uZh));

  // Unicode edge cases: surrogate gap skip, trailing max scalar, all max scalar, empty
  assert.equal(getPrefixUpperBound('\uD7FF'), '\uE000');
  assert.equal(getPrefixUpperBound('a\u{10FFFF}'), 'b');
  assert.equal(getPrefixUpperBound('\u{10FFFF}'), null);
  assert.equal(getPrefixUpperBound(''), null);
  const uEmoji = getPrefixUpperBound('🎮');
  assert.equal(uEmoji, String.fromCodePoint(0x1f3af));

  // Exact query: single-column equality, parameterized
  const exactNorm = buildCatalogExactQuery('v-full-1', 'name_norm', '赛博朋克 2077', 20);
  assert.equal(
    exactNorm.sql,
    'SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND name_norm = ? LIMIT 20',
  );
  assert.deepEqual(exactNorm.params, ['v-full-1', '赛博朋克 2077']);

  // Prefix query: BINARY half-open range, ORDER BY indexed column only (no OR/LIKE/temp B-tree)
  const prefZh = buildCatalogPrefixQuery('v-full-1', 'name_zh', '赛博朋克', 20);
  assert.equal(
    prefZh.sql,
    'SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND name_zh >= ? AND name_zh < ? ORDER BY name_zh ASC LIMIT 20',
  );
  assert.deepEqual(prefZh.params, ['v-full-1', '赛博朋克', uZh]);
  assert.ok(!/\bOR\b/i.test(prefZh.sql));
  assert.ok(!/\bLIKE\b/i.test(prefZh.sql));

  // Max code-point prefix omits upper bound cleanly
  const prefMax = buildCatalogPrefixQuery('v-full-1', 'name_norm', '\u{10FFFF}', 20);
  assert.equal(
    prefMax.sql,
    'SELECT appid, name, name_zh, aliases, app_type, release_year, status FROM catalog_apps WHERE version = ? AND name_norm >= ? ORDER BY name_norm ASC LIMIT 20',
  );
  assert.deepEqual(prefMax.params, ['v-full-1', '\u{10FFFF}']);
});

test('searchGames handles real-world trademark vs normal English TM names accurately', () => {
  const mkGame = (appId, nameZh, nameEn, aliases = []) => ({
    appId,
    slug: `g-${appId}`,
    nameZh,
    nameEn,
    aliases,
    developer: 'Test',
    publisher: 'Test',
    releaseDate: '2022-01-01',
    shortSummary: 'Test',
    headerImage: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/header.jpg',
    imageAttribution: 'Test',
    storeUrl: `https://store.steampowered.com/app/${appId}/`,
    catalogVerifiedAt: '2026-12-26T00:00:00Z',
    supportedRegions: ['CN'],
    baseEntitlementId: `app/${appId}`,
    caveats: [],
    entitlements: [],
    offers: [],
  });

  const games = [
    mkGame(409710, '生化奇兵：重制版', 'BioShock™ Remastered'),
    mkGame(1361510, '忍者神龟：施莱德的复仇', "Teenage Mutant Ninja Turtles: Shredder's Revenge", ['TMNT']),
    mkGame(1145360, '哈迪斯', 'Hades™'),
  ];

  // Pure trademark symbols return no match
  assert.deepEqual(searchGames(games, '™'), []);
  assert.deepEqual(searchGames(games, '™®'), []);

  // Normal English TM/TMNT still matches
  assert.equal(searchGames(games, 'TMNT')[0]?.game.appId, 1361510);
  assert.equal(searchGames(games, 'ｔｍ')[0]?.game.appId, 1361510);

  // Trademark-decorated titles match with or without ™
  assert.equal(searchGames(games, 'BioShock Remastered')[0]?.game.appId, 409710);
  assert.equal(searchGames(games, 'BioShock™ Remastered')[0]?.game.appId, 409710);
  assert.equal(searchGames(games, 'Hades')[0]?.game.appId, 1145360);

  // Trademark symbols inside titles must NEVER match plain "tm" / "ｔｍ"
  assert.equal(matchCuratedGame(games[0], '™'), null);
  assert.equal(matchCuratedGame(games[0], 'tm'), null);
  assert.equal(matchCuratedGame(games[0], 'ｔｍ'), null);
  assert.equal(matchCuratedGame(games[1], 'ｔｍ')?.score, 470);
});
