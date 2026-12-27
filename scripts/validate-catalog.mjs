import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const gamesDir = path.join(rootDir, 'src', 'data', 'games');

const VALID_CATEGORIES = new Set([
  'base',
  'story',
  'gameplay',
  'cosmetic',
  'audio_art',
  'consumable',
  'season_pass',
  'unknown',
]);
const VALID_OFFER_KINDS = new Set(['fixed', 'together', 'complete']);
const VALID_ENTITY_KINDS = new Set(['app', 'sub', 'bundle']);
const VALID_REGIONS = new Set(['CN', 'US']);

const REGION_CURRENCY = { CN: 'CNY', US: 'USD' };

function isHttpsSteamUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'store.steampowered.com';
  } catch {
    return false;
  }
}

const files = fs.readdirSync(gamesDir).filter((f) => f.endsWith('.json')).sort();
if (files.length === 0) {
  console.error('No game JSON files found in src/data/games/');
  process.exit(1);
}

let errors = 0;
const seenAppIds = new Set();

function fail(file, msg) {
  console.error(`[validate:data] ${file}: ${msg}`);
  errors++;
}

for (const file of files) {
  const raw = fs.readFileSync(path.join(gamesDir, file), 'utf8');
  let game;
  try {
    game = JSON.parse(raw);
  } catch (e) {
    fail(file, `invalid JSON: ${e.message}`);
    continue;
  }

  if (!Number.isInteger(game.appId) || game.appId <= 0) fail(file, 'invalid appId');
  if (seenAppIds.has(game.appId)) fail(file, `duplicate appId ${game.appId}`);
  seenAppIds.add(game.appId);
  if (!isHttpsSteamUrl(game.storeUrl)) fail(file, `invalid storeUrl: ${game.storeUrl}`);
  if (!Array.isArray(game.entitlements) || game.entitlements.length === 0) fail(file, 'missing entitlements');
  if (!Array.isArray(game.offers) || game.offers.length === 0) fail(file, 'missing offers');

  const entIds = new Set();
  for (const e of game.entitlements || []) {
    if (!e.id || entIds.has(e.id)) fail(file, `invalid or duplicate entitlement id: ${e.id}`);
    entIds.add(e.id);
    if (!VALID_CATEGORIES.has(e.category)) fail(file, `invalid category ${e.category} on ${e.id}`);
    if (!e.evidence || !isHttpsSteamUrl(e.evidence.sourceUrl)) {
      fail(file, `entitlement ${e.id} missing valid Steam evidence URL`);
    }
    if (!e.evidence?.verifiedAt || Number.isNaN(Date.parse(e.evidence.verifiedAt))) {
      fail(file, `entitlement ${e.id} missing valid verifiedAt timestamp`);
    }
  }

  if (!entIds.has(game.baseEntitlementId)) {
    fail(file, `baseEntitlementId ${game.baseEntitlementId} not found in entitlements`);
  }

  const offerIds = new Set();
  for (const o of game.offers || []) {
    if (!o.id || offerIds.has(o.id)) fail(file, `invalid or duplicate offer id: ${o.id}`);
    offerIds.add(o.id);
    if (!VALID_ENTITY_KINDS.has(o.entityKind)) fail(file, `invalid entityKind on ${o.id}`);
    if (!VALID_OFFER_KINDS.has(o.offerKind)) fail(file, `invalid offerKind on ${o.id}`);
    if (!isHttpsSteamUrl(o.storeUrl)) fail(file, `offer ${o.id} invalid storeUrl: ${o.storeUrl}`);
    if (!Array.isArray(o.grants) || o.grants.length === 0) fail(file, `offer ${o.id} has no grants`);

    for (const g of o.grants || []) {
      if (!entIds.has(g.entitlementId)) {
        fail(file, `offer ${o.id} grants unknown entitlement ${g.entitlementId}`);
      }
      if (!g.evidence || !isHttpsSteamUrl(g.evidence.sourceUrl)) {
        fail(file, `offer ${o.id} grant ${g.entitlementId} missing valid Steam evidence URL`);
      }
    }

    for (const req of o.requires || []) {
      if (!entIds.has(req)) fail(file, `offer ${o.id} requires unknown entitlement ${req}`);
    }

    for (const [region, snap] of Object.entries(o.prices || {})) {
      if (!VALID_REGIONS.has(region)) fail(file, `offer ${o.id} has unsupported region ${region}`);
      if (snap.region !== region) fail(file, `offer ${o.id} region mismatch ${snap.region} vs ${region}`);
      if (snap.currency !== REGION_CURRENCY[region]) {
        fail(file, `offer ${o.id} currency mismatch ${snap.currency} for region ${region}`);
      }
      if (snap.priceMinor !== null && (!Number.isSafeInteger(snap.priceMinor) || snap.priceMinor < 0)) {
        fail(file, `offer ${o.id} priceMinor must be null or non-negative integer minor unit`);
      }
      if (!isHttpsSteamUrl(snap.sourceUrl)) {
        fail(file, `offer ${o.id} price ${region} missing valid Steam sourceUrl`);
      }
      if (Number.isNaN(Date.parse(snap.fetchedAt)) || Number.isNaN(Date.parse(snap.validUntil))) {
        fail(file, `offer ${o.id} price ${region} has invalid fetchedAt/validUntil`);
      }
      if (o.offerKind === 'complete' && snap.completeItems) {
        for (const ci of snap.completeItems) {
          if (!Number.isSafeInteger(ci.priceMinor) || ci.priceMinor < 0) {
            fail(file, `offer ${o.id} completeItem invalid priceMinor`);
          }
          for (const id of ci.entitlementIds || []) {
            if (!entIds.has(id)) fail(file, `offer ${o.id} completeItem references unknown ${id}`);
          }
        }
      }
    }
  }
}

if (errors > 0) {
  console.error(`[validate:data] FAILED with ${errors} error(s).`);
  process.exit(1);
}

console.log(`[validate:data] OK: ${files.length} verified game catalog(s) passed schema & evidence checks.`);
