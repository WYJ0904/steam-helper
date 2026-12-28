import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveInput } from '../dist-qa/lib/steamIndex.js';
import { searchIntent, scoreTitle } from '../dist-qa/lib/searchIntent.js';
import { matchCuratedGame } from '../dist-qa/lib/search.js';

test('explicit AppID syntax and store links retain strict host and integer validation', () => {
  for (const x of [
    'AppID： １２３４',
    'app id 1234',
    'steam appid:1234',
    'https://store.steampowered.com/app/1234/Game/?l=tchinese',
  ])
    assert.deepEqual(resolveInput(x), { kind: 'app', id: 1234 });
  for (const x of [
    'https://store.steampowered.com.bad/app/1234',
    'https://store.steampowered.com@evil.com/app/1234',
    'appid:4294967296',
  ])
    assert.equal(resolveInput(x), null);
});
test('title ranking handles punctuation, numerals, aliases, script, edits and edition qualifiers', () => {
  for (const [q, expected, other] of [
    ['艾爾登法環', 'ELDEN RING', 'Elden Ring Nightreign'],
    ['Chronicles IV', 'Chronicles 4', 'Chronicles 40'],
    ['試煉之地 3', '试炼之地 3', '试炼之地 30'],
    ['Civ 6', 'Sid Meier’s Civilization® VI', 'Sid Meier’s Civilization® VII'],
    ['惡靈古堡２ 原版', 'Resident Evil 2 (1998)', 'Resident Evil 2'],
    ['生化危机２重制版', 'Resident Evil 2', 'Resident Evil 2 (1998)'],
    ['Everlite 2001', 'Everlite (2001)', 'Everlite'],
    ['Orange Stduio', 'Orange Studio', 'Orange Studio Collection'],
    ['Frost-Farm™', 'Frost Farm', 'Frost Farm Deluxe'],
    ['星際大戰', 'Star Wars', 'Stardew Valley'],
    ['戰錘３', 'Total War: WARHAMMER III', 'Total War: WARHAMMER 40,000'],
  ]) {
    const intent = searchIntent(q);
    const a = scoreTitle(intent, expected),
      b = scoreTitle(intent, other);
    assert.ok(a > 0 && a > b, q + ' ' + a + ' vs ' + b);
  }
  assert.equal(scoreTitle(searchIntent('ab'), 'ac'), 0);
  assert.equal(scoreTitle(searchIntent('rpg 25'), 'RPG 26'), 0);
});
test('combined title and DLC query resolves the correct parent without matching sibling games', () => {
  const game = {
    appId: 8,
    nameZh: '测试游戏',
    nameEn: 'Test Game',
    aliases: [],
    entitlements: [
      { nameEn: 'After the Moon', nameZh: '月落之后' },
      { nameZh: '其他游戏', nameEn: 'Other', isCrossGame: true },
    ],
  };
  assert.ok(matchCuratedGame(game, '测试游戏：月落之后'));
  assert.equal(matchCuratedGame(game, '其他游戏'), null);
});

test('exact bilingual titles outrank sequels and demos, independently of the language order', () => {
  for (const [q, title] of [
    ['Sky Farm', '天空农场 Sky Farm'],
    ['天空农场', 'Sky Farm 天空农场'],
  ]) {
    const s = searchIntent(q);
    assert.ok(scoreTitle(s, title) > scoreTitle(s, q + ' Survivors Demo'));
    assert.ok(scoreTitle(s, title) > scoreTitle(s, q + ' Survivors'));
  }
});
test('short franchise initials and common Chinese series name variants support numbered titles', () => {
  for (const [q, title] of [
    ['CS2', 'Counter-Strike 2'],
    ['传送门２', 'Portal 2'],
    ['荒野大鏢客２', 'Red Dead Redemption 2'],
    ['三國 全面戰爭', 'Total War: Three Kingdoms'],
  ]) {
    assert.ok(scoreTitle(searchIntent(q), title) >= 850, q);
  }
});

test('specialized VR and retired editions are demoted only for a general series search', () => {
  const broad = searchIntent('Ancient Kingdoms 2');
  const regular = 'Ancient Kingdoms II: Definitive Edition';
  for (const suffix of ['VR', '(Retired)', 'Demo']) {
    const other = 'Ancient Kingdoms II ' + suffix;
    assert.ok(scoreTitle(broad, regular) > scoreTitle(broad, other));
    assert.ok(scoreTitle(searchIntent(other), other) > scoreTitle(searchIntent(other), regular));
  }
});

import { compactTitleQuery } from '../dist-qa/lib/searchIntent.js';
test('long compact inputs never exceed the D1 fifty-byte pattern cap', () => {
  for (const title of ['zznosuchsteamtitle874214568', '夏日冒险故事完整版特别收藏版'.repeat(4), '𠀀'.repeat(65)]) {
    const record = compactTitleQuery('v', title);
    assert(record);
    const patterns = record.params.filter((s) => s.includes('*'));
    assert(patterns.length > 1);
    for (const p of patterns) assert(Buffer.byteLength(p) <= 50, p);
    assert.equal(patterns.join('').replaceAll('*', ''), title);
  }
});
