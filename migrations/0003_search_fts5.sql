-- Task 6: Search index optimization for 211,123+ Steam games.
-- 1) Drops redundant idx_catalog_apps_appid (already covered by PRIMARY KEY (version, appid)).
-- 2) Adds an external-content FTS5 trigram table (catalog_fts) for active substring lookups
--    so typo/substring queries avoid scanning all 211,123 rows on D1!
-- NOTE: In Cloudflare D1, execute migrations against a staging/local DB and verify storage
-- footprint (~25-35 MB for 211k rows with trigram) before enabling on production.

DROP INDEX IF EXISTS idx_catalog_apps_appid;

CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
  appid UNINDEXED,
  name_norm,
  name_zh,
  aliases,
  tokenize = 'trigram'
);
