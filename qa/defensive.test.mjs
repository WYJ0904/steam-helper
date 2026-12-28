import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSteamLookup } from '../dist-qa/lib/onDemand.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('defensive: src/main.tsx only hydrates element children and ignores SSR comment/whitespace nodes', () => {
  const mainSrc = readText('src/main.tsx');
  assert.ok(!mainSrc.includes('hasChildNodes('), 'must not treat comment/text nodes as SSR markup');
  assert.ok(mainSrc.includes('rootEl.firstElementChild !== null'), 'must check for real element child before hydrateRoot');
  assert.ok(mainSrc.includes("data-no-hydrate"), 'must keep data-no-hydrate opt-out');
  assert.ok(mainSrc.includes('hydrateRoot('), 'must keep hydrateRoot for prerendered pages');
  assert.ok(mainSrc.includes('createRoot('), 'must keep createRoot for empty SPA shell');
});

test('defensive: onDemand enforces fixed Steam origin, redirect manual, circuit breaker, and safe defaults', async () => {
  const seenUrls = [];
  const seenRedirects = [];

  // Arbitrary storeOrigin MUST be ignored and forced back to https://store.steampowered.com
  const evilSvc = createSteamLookup({
    allowStore: true,
    storeOrigin: 'https://evil.example',
    fetcher: async (url, init) => {
      seenUrls.push(String(url));
      seenRedirects.push(init?.redirect);
      return new Response('', { status: 302, headers: { Location: 'https://evil.example/bounce' } });
    },
  });

  const redirectRes = await evilSvc.lookup('2050650', 'CN');
  assert.equal(redirectRes.status, 'upstream_error');
  assert.ok(seenUrls[0].startsWith('https://store.steampowered.com/api/appdetails'));
  assert.equal(seenRedirects[0], 'manual');

  // lookupPackage must also force fixed origin, redirect manual, and preserve AppID when name missing
  const pkgUrls = [];
  const pkgSvc = createSteamLookup({
    allowStore: true,
    storeOrigin: 'https://evil.example',
    fetcher: async (url, init) => {
      pkgUrls.push(String(url));
      assert.equal(init?.redirect, 'manual');
      return new Response(
        JSON.stringify({
          '12345': {
            success: true,
            data: {
              name: 'Test Pkg',
              price: { currency: 'CNY', final: -100, initial: 1000, discount_percent: 10 },
              apps: [{ id: 2050650 }],
            },
          },
        }),
        { status: 200 },
      );
    },
  });
  const pkgRes = await pkgSvc.lookupPackage(12345, 'CN');
  assert.ok(pkgUrls[0].startsWith('https://store.steampowered.com/api/packagedetails'));
  assert.equal(pkgRes.status, 'ok');
  assert.equal(pkgRes.priceMinor, null, 'negative price must not be accepted');
  assert.deepEqual(pkgRes.apps, [{ appid: 2050650, name: 'Steam 商品 2050650' }]);

  // Circuit breaker opens after 5 consecutive failures
  let callCount = 0;
  const breakerSvc = createSteamLookup({
    allowStore: true,
    fetcher: async () => {
      callCount++;
      return new Response('err', { status: 503 });
    },
  });
  for (let i = 0; i < 5; i++) {
    const r = await breakerSvc.lookup(String(1000 + i), 'CN');
    assert.equal(r.status, 'upstream_error');
  }
  assert.equal(callCount, 5);
  const shortCircuited = await breakerSvc.lookup('2000', 'CN');
  assert.equal(shortCircuited.status, 'upstream_error');
  assert.equal(callCount, 5, 'circuit breaker must short-circuit 6th call without hitting upstream');
});

test('defensive: local-steam-bridge, worker, and wrangler.jsonc satisfy local/preview safety contracts', () => {
  const bridge = readText('scripts/local-steam-bridge.mjs');
  assert.ok(bridge.includes("'127.0.0.1'"), 'bridge must bind only 127.0.0.1');
  assert.ok(bridge.includes("method !== 'GET' && method !== 'HEAD'"), 'bridge must restrict HTTP methods');
  assert.ok(bridge.includes('readTextLimited('), 'bridge must bound response body size');
  const bridgeFetchMatches = bridge.match(/await fetch\(/g) || [];
  const bridgeManualMatches = bridge.match(/redirect: 'manual'/g) || [];
  assert.ok(bridgeFetchMatches.length >= 3);
  assert.equal(bridgeManualMatches.length, bridgeFetchMatches.length, 'every bridge fetch must set redirect: manual');

  const worker = readText('worker/index.ts');
  assert.ok(worker.includes("env.PREVIEW_MODE !== 'false'"), 'preview mode must default to true');
  assert.ok(worker.includes("env.LIVE_STORE_ENABLED === 'true'"), 'live store must default to false');
  assert.ok(worker.includes("env.LOCAL_STEAM_BRIDGE === 'http://127.0.0.1:8789'"), 'bridge must be fixed allowlist');
  assert.ok(worker.includes('Number.isFinite(validUntilMs)'), 'price_overrides valid_until must guard NaN');
  assert.ok(worker.includes('res = await fetch(url, { redirect: \'manual\', signal: ctrl.signal });'), 'scheduled fetch must set redirect: manual');

  const wranglerRaw = readText('wrangler.jsonc');
  assert.ok(!/STEAM_WEB_API_KEY\s*["']\s*:/.test(wranglerRaw), 'must never embed STEAM_WEB_API_KEY in wrangler.jsonc');
  assert.ok(/"production"\s*:\s*\{[\s\S]*"database_name"\s*:\s*"replace-with-your-database"/.test(wranglerRaw), 'production must bind replace-with-your-database D1');
  assert.ok(/"production"\s*:\s*\{[\s\S]*"LIVE_STORE_ENABLED"\s*:\s*"true"/.test(wranglerRaw), 'production LIVE_STORE_ENABLED must be explicitly enabled');
  assert.ok(/"production"\s*:\s*\{[\s\S]*"PREVIEW_MODE"\s*:\s*"false"/.test(wranglerRaw), 'production PREVIEW_MODE must be false');
  assert.ok(/"production"\s*:\s*\{[\s\S]*"crons"\s*:\s*\[\s*"0 \*\/6 \* \* \*"\s*\]/.test(wranglerRaw), 'production must configure 6h price/cache cron trigger');
});
