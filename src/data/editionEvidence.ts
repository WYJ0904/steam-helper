import type { StoreRegion } from '../types/catalog.js';

// Public package API often exposes only a base executable. These records contain
// assertions from scoped publisher/Store copy, never prices or eligibility by name.
// Require the exact region, base app, active SKU and primary license at runtime.
export interface EditionStatement {
  baseId: number;
  markets: StoreRegion[];
  regionalSkus?: Partial<Record<StoreRegion, { editionId: number; standardId?: number; upgradeId?: number }>>;
  editionId: number;
  upgradeId?: number;
  standardId?: number;
  extras?: string;
  includedIds?: number[];
  source: string;
  terms?: string;
  checked: string;
}
export const editionStatements: EditionStatement[] = [
  {
    baseId: 4435490,
    markets: ['CN', 'US', 'JP', 'HK', 'TW', 'GB', 'EU'],
    regionalSkus: { JP: { standardId: 1743484, editionId: 1641555 } },
    editionId: 1641553,
    standardId: 1743482,
    upgradeId: 1743485,
    extras: '金库版奖励（特战包、武器收藏、无人区奖励及一个赛季的黑色组织）',
    source: 'https://store.steampowered.com/app/4435490/?l=schinese&cc=cn',
    terms:
      'https://www.callofduty.com/blog/2026/05/call-of-duty-modern-warfare-4-preorder-benefits-game-editions-details',
    checked: '2026-12-27T17:34:19Z',
  },
  {
    baseId: 381210,
    markets: ['CN', 'US', 'JP', 'HK', 'TW', 'GB', 'EU'],
    editionId: 1100714,
    includedIds: [2526530, 2526540, 2526550],
    source: 'https://store.steampowered.com/app/381210/?l=english&cc=cn',
    checked: '2026-12-27T17:34:19Z',
  },
];

// Content explicitly integrated by the publisher. This is access via the
// base license, not an assertion that Steam issued each retired DLC SKU.
export const integratedContent = [
  {
    baseId: 236850,
    ids: [338163, 310031, 486570, 625171],
    source:
      'https://store.steampowered.com/news/posts/?appids=236850&enddate=1727785077&feed=steam_community_announcements',
  },
];

export const modeEvidence = [
  {
    baseId: 3595270,
    modes: ['战役', '多人模式', '丧尸模式'],
    source: 'https://www.callofduty.com/en/store/games/modernwarfare3',
  },
];

// Each row is the published roster on /app/<appid>/?l=english. Characters
// overlap across packs. Purchasing the same character does not give another
// package license or the other package's exclusive cosmetics.
const dark = [
  'The Hag',
  'The Doctor',
  'The Clown',
  'The Spirit',
  'Ace Visconti',
  'Feng Min',
  'Kate Denson',
  'Adam Francis',
];
const wounds = [
  'The Legion',
  'The Plague',
  'The Oni',
  'The Deathslinger',
  'Jeff Johansen',
  'Jane Romero',
  'Yui Kimura',
  'Zarina Kassir',
];
const tales = [
  'The Blight',
  'The Twins',
  'The Trickster',
  'Felix Richter',
  'Élodie Rakoto',
  'Yun-Jin Lee',
  'Mikaela Reid',
];
const hunt = [
  'The Artist',
  'The Dredge',
  'The Knight',
  'The Skull Merchant',
  'Jonah Vasquez',
  'Haddie Kaur',
  'Vittorio Toscano',
  'Thalita Lyra',
  'Renato Lyra',
];
export const playableRosters: { baseId: number; members: Map<number, string[]> }[] = [
  {
    baseId: 381210,
    members: new Map([
      [2526530, dark],
      [2526540, wounds],
      [2526550, tales],
      [2922730, hunt],
      [1622940, [...dark.slice(0, 4), ...wounds.slice(0, 4), ...tales.slice(0, 3)]],
      [1622941, [...dark.slice(4), ...wounds.slice(4), ...tales.slice(3)]],
      [1199880, ['The Oni', 'Yui Kimura']],
      [1251000, ['The Deathslinger', 'Zarina Kassir']],
      [1763310, ['Mikaela Reid']],
      [2198470, ['The Knight', 'Vittorio Toscano']],
    ]),
  },
];
