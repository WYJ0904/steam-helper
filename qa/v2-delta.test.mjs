import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { makeDelta } from '../scripts/catalog-delta.mjs';
const app = (appid, name, price_change_number = 0) => ({ appid, name, last_modified: 822, price_change_number });
const prior = { type: 'game', started: 800, items: [app(1, 'First'), app(2, 'Second')], total: 2 };
const next = {
  type: 'game',
  started: 900,
  since: 200,
  items: [app(1, 'First', 11), app(2, 'Renamed'), app(3, "A'; -- 第三部")],
  total: 3,
};
test('bounded increment is atomic, preserves aliases, FTS search, row IDs and prior catalog versions', () => {
  const db = new DatabaseSync(':memory:');
  for (const name of ['0001_v12_catalog', '0004_fts5_version'])
    db.exec(readFileSync('migrations/' + name + '.sql', 'utf8'));
  db.exec(`INSERT INTO catalog_meta VALUES('active_version','v'),('searchable_count','2'),('fts_version','v');
    INSERT INTO catalog_apps(version,appid,name,name_norm,name_zh,aliases) VALUES
      ('v',1,'First','first','首作','first game'),('v',2,'Second','second','第二部','original'),('old',2,'Second','second',null,null);
    INSERT INTO catalog_fts(version,appid,name_norm,name_zh,aliases) SELECT version,appid,name_norm,name_zh,aliases FROM catalog_apps;`);
  const { sql, ...report } = makeDelta(prior, next, 'v');
  assert.deepEqual(report, { added: 1, renamed: 1, changed: 3, total: 3 });
  assert.doesNotMatch(sql, /\b(DROP|DELETE|TRUNCATE|CREATE|REINDEX|ALTER)\b/i);
  const rows = () =>
    db
      .prepare('SELECT version,appid,name_norm,name_zh,aliases,rowid FROM catalog_fts ORDER BY rowid')
      .all()
      .map(Object.values);
  const before = rows();
  db.exec('BEGIN;' + sql + 'ROLLBACK;');
  assert.deepEqual(rows(), before);
  db.exec('BEGIN;' + sql + 'COMMIT;');
  const after = rows();
  assert.deepEqual(after[0], before[0]);
  assert.deepEqual(after[2], before[2]);
  assert.deepEqual(after[1], ['v', 2, 'renamed', '第二部', 'original', 2]);
  assert.equal(
    db.prepare("SELECT appid FROM catalog_fts WHERE catalog_fts MATCH '第三部' AND version='v'").get().appid,
    3,
  );
  assert.equal(
    db.prepare("SELECT appid FROM catalog_fts WHERE catalog_fts MATCH 'renamed' AND version='v'").get().appid,
    2,
  );
  assert.equal(
    db.prepare('SELECT price_change_number FROM catalog_apps WHERE appid=1').get().price_change_number,
    11,
  );
  assert.throws(() => db.exec(sql));
  assert.throws(() => db.exec(makeDelta(prior, next, 'other').sql));
  assert.deepEqual(rows(), after);
});
test('delta refuses deletions, duplicate IDs, unrelated cursors and malformed catalog entries', () => {
  for (const changed of [
    { items: [app(1, 'first')], total: 1 },
    { items: [app(1, 'test'), app(1, 'test'), app(2, 'ok')] },
    { since: 0 },
    { type: 'dlc' },
    { items: [app(1, 'test'), app(2, 'ok'), app(4, '')] },
  ])
    assert.throws(() => makeDelta(prior, { ...next, ...changed }, 'v'));
});

test('metadata-only updates preserve existing normalized title bytes and FTS identity', () => {
  const db = new DatabaseSync(':memory:');
  for (const name of ['0001_v12_catalog', '0004_fts5_version'])
    db.exec(readFileSync('migrations/' + name + '.sql', 'utf8'));
  db.exec("INSERT INTO catalog_meta VALUES('active_version','v'),('searchable_count','1'),('fts_version','v')");
  db.exec("INSERT INTO catalog_apps(version,appid,name,name_norm) VALUES ('v',1,'A  Game','a  game')");
  db.exec('INSERT INTO catalog_fts(version,appid,name_norm) SELECT version,appid,name_norm FROM catalog_apps');
  const { sql } = makeDelta(
    { ...prior, total: 1, items: [app(1, 'A  Game')] },
    { ...next, total: 1, items: [app(1, 'A  Game', 11)] },
    'v',
  );
  db.exec(sql);
  assert.equal(
    db
      .prepare(
        'SELECT count(*) n FROM catalog_apps a JOIN catalog_fts f ON a.appid=f.appid AND a.name_norm=f.name_norm',
      )
      .get().n,
    1,
  );
});
