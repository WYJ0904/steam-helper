import fs from 'node:fs';
export const evidenceDir = process.env.STEAM_EVIDENCE_DIR ?? 'scripts/snapshots/v21';
export const read = (name) => JSON.parse(fs.readFileSync(evidenceDir + '/' + name + '.json', 'utf8'));
export const cases = [
  { id: 1938090, query: '使命召唤' },
  { id: 1222670, query: '模拟人生4' },
  { id: 236850, query: '欧陆风云4' },
  { id: 281990, query: '群星' },
  { id: 1158310, query: '十字军之王3' },
  { id: 255710, query: '城市天际线' },
  { id: 218620, query: 'PAYDAY 2' },
  { id: 227300, query: '欧洲卡车模拟2' },
  { id: 1465360, query: 'SnowRunner' },
  { id: 381210, query: '黎明杀机' },
  { id: 270880, query: 'American Truck Simulator' },
];
export const roots = cases.map((x) => x.id);
export function loadResponse(id) {
  if (process.env.AUDIT_WORKER_DIR)
    return JSON.parse(fs.readFileSync(process.env.AUDIT_WORKER_DIR + '/' + id + '.json', 'utf8')).game;
  return read('game-' + id);
}
