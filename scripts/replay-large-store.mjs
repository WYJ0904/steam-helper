import {
  listedApp,
  buildStoreGame,
  buildLauncher,
  linkedDlcIds,
  externalParents,
} from '../dist-qa/lib/largeStore.js';
import { buildRecommendation, getGoalTargetIds } from '../dist-qa/solver/recommend.js';
import fs from 'node:fs';
import { roots, evidenceDir } from './large-store-cases.mjs';
const dir = evidenceDir + '/';
const read = (f) => JSON.parse(fs.readFileSync(dir + f + '.json', 'utf8'));
const catalog = (id) => {
  const top = read('app-' + id + '-schinese')[id].data;
  const main = read('base-' + id).response.store_items[0];
  const items = fs
    .readdirSync(dir)
    .filter((x) => x.startsWith('kids-' + id + '-'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .flatMap((x) => read(x.slice(0, -5)).response.store_items);
  return { top, main, items };
};
const parse = (x) => listedApp(x, x.id, 'CN');
for (const id of roots) {
  const { top, main, items } = catalog(id);
  const primary = parse(main);
  const kids = items.map(parse).filter(Boolean);
  const linkedIds = linkedDlcIds(primary, kids, top.dlc);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('linked-' + id + '-') || (primary.linkedGames.length && f.startsWith('own-')));
  for (const f of files) kids.push(...read(f.slice(0, -5)).response.store_items.map(parse).filter(Boolean));
  const bundleIds = [
    ...new Set([primary, ...kids].flatMap((x) => x.offers.filter((o) => o.kind === 'bundle').map((o) => o.id))),
  ];
  const bundles = bundleIds.flatMap((b) => {
    const h = read('bundle-' + b);
    const raw = h.match(/data-ds-bundle-data="([^"]+)"/)?.[1];
    if (!raw) return [];
    return [
      {
        id: b,
        title: '',
        bundleData: JSON.parse(raw.replaceAll('&quot;', '"').replaceAll('&amp;', '&')),
        officialCurrency: h.match(/itemprop="priceCurrency"\s+content="([A-Z]{3})"/i)?.[1],
      },
    ];
  });
  const timestamp = fs.statSync(dir + 'base-' + id + '.json').mtimeMs;
  const relatedGames = externalParents(primary, kids)
    .filter((id) => roots.includes(id))
    .map((id) => parse(catalog(id).main));
  const input = {
    main: primary,
    linkedIds,
    relatedGames,
    region: 'CN',
    items: kids,
    bundles,
    timestamp,
    listedIds: [...new Set(top.dlc)],
    headerImage: top.header_image,
  };
  const game = primary.linkedGames.length
    ? buildLauncher(input, read('hub-products').response.store_items.map(parse).filter(Boolean))
    : buildStoreGame(input);
  fs.writeFileSync(dir + 'game-' + id + '.json', JSON.stringify(game));
  console.log(id, {
    listed: game.storeScope.listedIds.length,
    verified: game.storeScope.verifiedIds.length,
    offers: game.offers.length,
    available: game.entitlements
      .filter((e) => !e.isCrossGame && e.availability === 'unavailable')
      .map((e) => [e.appId, e.nameZh.slice(-14)])
      .slice(0, 6),
    incomplete: game.offers.filter((o) => o.contentsIncomplete).map((o) => o.id),
    presets: game.offers.filter((o) => o.isEditionPreset).map((o) => [o.id, o.grants.length]),
    goals: ['story', 'playable', 'all_dlc'].map((g) => getGoalTargetIds(game, g, []).length),
    bytes: JSON.stringify(game).length,
  });
  if (game.storeScope.titles)
    for (const g of game.storeScope.titles)
      console.log(
        g.appId,
        g.nameZh,
        g.storeScope.modes,
        g.storeScope.verifiedIds.length,
        g.offers.filter((o) => o.isEditionPreset || o.editionTier === 'upgrade').map((o) => o.id),
        g.storeScope.otherOffers.length,
        buildRecommendation(g, 'CN', [], getGoalTargetIds(g, 'story', []), {}, timestamp).primary?.totalMinor,
      );
}
