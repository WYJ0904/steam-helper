import type { GameRecord } from '../types/catalog.js';
import re4 from './games/2050650.json';
import re8 from './games/1196590.json';
import cp2077 from './games/1091500.json';
import sottr from './games/750920.json';
import metro from './games/412020.json';

export const GAMES: GameRecord[] = [
  re4 as GameRecord,
  re8 as GameRecord,
  cp2077 as GameRecord,
  metro as GameRecord,
  sottr as GameRecord,
];

export function getGameByAppId(appId: number): GameRecord | undefined {
  return GAMES.find((g) => g.appId === appId);
}
