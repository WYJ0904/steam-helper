import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getDlcStatusKey,
  isValidSteamId64,
  mergeImportedLibrary,
  parseBatchOwnedInput,
  parseSteamProfileInput,
  summarizeDlcConfirmation,
} from '../dist-qa/lib/steamInventory.js';

test('Task 1: parseSteamProfileInput accepts valid SteamID64, profiles, vanity URLs and blocks SSRF/secrets', () => {
  const sid = parseSteamProfileInput('76561198000000001');
  assert.equal(sid.kind, 'steamid64');
  assert.equal(sid.steamId64, '76561198000000001');

  // Fullwidth digits from Chinese IME
  const fw = parseSteamProfileInput('７６５６１１９８００００００００１');
  assert.equal(fw.kind, 'steamid64');
  assert.equal(fw.steamId64, '76561198000000001');

  const prof = parseSteamProfileInput('https://steamcommunity.com/profiles/76561198000000001/games/?tab=all');
  assert.equal(prof.kind, 'steamid64');
  assert.equal(prof.steamId64, '76561198000000001');

  const vanity = parseSteamProfileInput('steamcommunity.com/id/gabelogannewell');
  assert.equal(vanity.kind, 'vanity');
  assert.equal(vanity.vanity, 'gabelogannewell');

  // Reject invalid SteamID64 ranges
  assert.equal(isValidSteamId64('12345678901234567'), false);
  assert.equal(parseSteamProfileInput('12345678901234567').kind, 'invalid');

  // Reject SSRF & malicious URLs
  for (const bad of [
    'http://127.0.0.1/profiles/76561198000000001',
    'https://steamcommunity.com.evil.example/id/test',
    'https://user:pass@steamcommunity.com/id/test',
    'https://steamcommunity.com:8443/id/test',
    'https://steamcommunity.com\\@evil.com/id/test',
    'javascript:alert(1)',
    'steamLoginSecure=abc123def456',
    'Cookie: sessionid=xyz',
  ]) {
    const res = parseSteamProfileInput(bad);
    assert.equal(res.kind, 'invalid', `must reject: ${bad}`);
  }
});

test('Task 1: parseBatchOwnedInput supports GetOwnedGames JSON, arrays, CSV, links and rejects secrets', () => {
  const apiJson = parseBatchOwnedInput(JSON.stringify({
    response: {
      game_count: 2,
      games: [
        { appid: 2050650, name: 'Resident Evil 4', playtime_forever: 600 },
        { appid: 1196590, name: 'Resident Evil Village', playtime_forever: 120 },
        { appid: 2050650, name: 'Duplicate' },
      ],
    },
  }));
  assert.equal(apiJson.error, undefined);
  assert.equal(apiJson.games.length, 2);
  assert.equal(apiJson.games[0].name, 'Resident Evil 4');

  const csv = parseBatchOwnedInput('appid,name\n2050650,生化危机4\n1091500,赛博朋克2077\ninvalid_id\nhttps://store.steampowered.com/app/412020/');
  assert.equal(csv.error, undefined);
  assert.deepEqual(csv.games.map((g) => g.appId), [2050650, 1091500, 412020]);
  assert.equal(csv.rejectedCount, 1);

  const secret = parseBatchOwnedInput('steamLoginSecure=deadbeef 2050650');
  assert.ok(secret.error);
  assert.equal(secret.games.length, 0);
});

test('Task 1: summarizeDlcConfirmation defaults unconfirmed DLCs to unknown (NEVER assumes unowned)', () => {
  const game = {
    appId: 2050650,
    baseEntitlementId: 'app/2050650',
    entitlements: [
      { id: 'app/2050650', nameZh: '本体', category: 'base' },
      { id: 'app/2109300', nameZh: '逆命殊途', category: 'story', isFree: false },
      { id: 'app/2109301', nameZh: '额外扩展包', category: 'cosmetic', isFree: false },
      { id: 'app/2109302', nameZh: '免费佣兵模式', category: 'gameplay', isFree: true },
    ],
  };

  const lib = mergeImportedLibrary(null, [{ appId: 2050650, name: 'RE4' }], {
    source: 'batch',
    nowIso: '2026-12-27T00:00:00Z',
  });
  const s1 = summarizeDlcConfirmation(game, lib, ['app/2050650']);
  assert.equal(s1.isBaseImported, true);
  assert.equal(s1.unknownCount, 2);
  assert.equal(s1.unownedCount, 0);
  assert.deepEqual(s1.unknownIds.sort(), ['app/2109300', 'app/2109301']);

  lib.dlcStatus[getDlcStatusKey(2050650, 'app/2109300')] = 'owned';
  lib.dlcStatus[getDlcStatusKey(2050650, 'app/2109301')] = 'unowned';
  const s2 = summarizeDlcConfirmation(game, lib, ['app/2050650', 'app/2109300']);
  assert.equal(s2.ownedCount, 1);
  assert.equal(s2.unownedCount, 1);
  assert.equal(s2.unknownCount, 0);
});
