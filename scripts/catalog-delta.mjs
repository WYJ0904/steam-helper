// Prepare a bounded atomic increment for an existing version. Does not contact D1.
// Run the entire file in ONE transactional import after a read-only preflight.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const quote = (x) => "'" + x.replaceAll("'", "''") + "'";
function checkSnapshot(s) {
  assert(
    s.type === 'game' &&
      Number.isSafeInteger(s.started) &&
      s.started > 0 &&
      s.total === s.items?.length &&
      s.total > 0,
  );
  const seen = new Map();
  for (const row of s.items) {
    assert(Number.isInteger(row.appid) && row.appid > 0 && row.appid <= 4294967295 && !seen.has(row.appid));
    assert(typeof row.name === 'string' && row.name.trim() && row.name.length <= 1024 && !row.name.includes('\0'));
    for (const x of [row.last_modified, row.price_change_number])
      assert(x === null || (Number.isSafeInteger(x) && x >= 0));
    seen.set(row.appid, row);
  }
  return seen;
}
export function makeDelta(prior, next, version) {
  const a = checkSnapshot(prior),
    b = checkSnapshot(next);
  assert(/^[a-z0-9._-]{1,80}$/i.test(version));
  assert(next.started > prior.started && next.since === Math.max(0, prior.started - 600));
  for (const id of a.keys()) assert(b.has(id), 'refusing to remove an existing ID');
  const added = [],
    renamed = [],
    changes = [];
  for (const item of b.values()) {
    const prev = a.get(item.appid);
    if (!prev) added.push(item.appid);
    else if (prev.name !== item.name) renamed.push(item.appid);
    else if (prev.last_modified === item.last_modified && prev.price_change_number === item.price_change_number)
      continue;
    changes.push([
      item.appid,
      item.name,
      item.name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim(),
      item.last_modified,
      item.price_change_number,
    ]);
  }
  assert(
    changes.length <= 10000 && added.length + renamed.length <= 2000,
    'split large updates into reviewed increments',
  );
  const v = quote(version);
  const sql = [];
  // catalog_meta.value is NOT NULL. Fail the transaction on a different generation or count.
  const guard = (condition) =>
    sql.push(
      "INSERT INTO catalog_meta(key,value) SELECT 'invalid_delta',NULL WHERE NOT COALESCE((" + condition + '),0);',
    );
  const meta = (k) => '(SELECT value FROM catalog_meta WHERE key=' + quote(k) + ')';
  const counts = (n) =>
    '(SELECT count(*) FROM catalog_apps WHERE version=' +
    v +
    ')=' +
    n +
    ' AND (SELECT count(*) FROM catalog_fts WHERE version=' +
    v +
    ')=' +
    n;
  guard(
    meta('active_version') +
      '=' +
      v +
      ' AND ' +
      meta('fts_version') +
      '=' +
      v +
      ' AND ' +
      meta('searchable_count') +
      "='" +
      a.size +
      "' AND " +
      counts(a.size),
  );
  guard('COALESCE(CAST(' + meta('catalog_cursor') + ' AS INTEGER),' + prior.started + ')=' + prior.started);
  if (added.length)
    guard('NOT EXISTS(SELECT 1 FROM catalog_apps WHERE version=' + v + ' AND appid IN (' + added.join(',') + '))');
  for (let offset = 0; offset < changes.length; offset += 180) {
    // Keep arbitrary punctuation, including embedded semicolons, out of the SQL parser.
    const hex = Buffer.from(JSON.stringify(changes.slice(offset, offset + 180))).toString('hex');
    const statement = `INSERT INTO catalog_apps(version,appid,name,name_norm,last_modified,price_change_number,app_type,status)
      SELECT ${v},json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
        json_extract(value,'$[3]'),json_extract(value,'$[4]'),'game','synced'
      FROM json_each(CAST(X'${hex}' AS TEXT)) WHERE true
      ON CONFLICT(version,appid) DO UPDATE SET name=excluded.name,
        name_norm=CASE WHEN catalog_apps.name=excluded.name THEN catalog_apps.name_norm ELSE excluded.name_norm END,
        last_modified=excluded.last_modified,price_change_number=excluded.price_change_number;`;
    assert(statement.length < 90000, 'delta SQL chunk too long');
    sql.push(statement);
  }
  if (renamed.length)
    sql.push(`UPDATE catalog_fts SET name_norm=(SELECT a.name_norm FROM catalog_apps a
    WHERE a.version=catalog_fts.version AND a.appid=catalog_fts.appid)
    WHERE version=${v} AND appid IN (${renamed.join(',')});`);
  if (added.length)
    sql.push(`INSERT INTO catalog_fts(version,appid,name_norm,name_zh,aliases)
    SELECT version,appid,name_norm,COALESCE(name_zh,''),COALESCE(aliases,'') FROM catalog_apps
    WHERE version=${v} AND appid IN (${added.join(',')});`);
  guard(counts(b.size));
  const names = [...added, ...renamed];
  if (names.length)
    guard(`(SELECT count(DISTINCT f.appid) FROM catalog_fts f CROSS JOIN catalog_apps a
    WHERE f.version=${v} AND f.appid IN (${names.join(',')}) AND a.version=f.version AND a.appid=f.appid
    AND a.name_norm=f.name_norm)=${names.length}`);
  sql.push(`INSERT OR REPLACE INTO catalog_meta(key,value) VALUES ('searchable_count','${b.size}'),
    ('catalog_cursor','${next.started}'),('last_sync_at','${new Date(next.started * 1000).toISOString()}');`);
  return {
    sql: sql.join('\n') + '\n',
    added: added.length,
    renamed: renamed.length,
    changed: changes.length,
    total: b.size,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [prior, next, version, out] = process.argv.slice(2);
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const { sql, ...stats } = makeDelta(read(prior), read(next), version);
  fs.writeFileSync(out, sql, { flag: 'wx' });
  console.log(stats);
}
