-- Round 2 Audit Remediation (NEW-08):
-- Never mutate an already-committed migration (0003_search_fts5.sql).
-- Upgrades catalog_fts from legacy 4-column schema (appid, name_norm, name_zh, aliases)
-- to version-tagged schema so atomic blue/green catalog rebuilds never touch live queries.
-- NOTE: catalog_fts is a derived search index rebuilt from catalog_apps; dropping and
-- recreating it does NOT drop or alter catalog_apps, price_snapshots, or price_history_stats.

DROP TABLE IF EXISTS catalog_fts;

CREATE VIRTUAL TABLE catalog_fts USING fts5(
  version UNINDEXED,
  appid UNINDEXED,
  name_norm,
  name_zh,
  aliases,
  tokenize = 'trigram'
);
