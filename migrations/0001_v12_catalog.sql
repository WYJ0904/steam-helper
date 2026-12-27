-- Local SQLite / D1 schema for V1.2 searchable Steam catalog, persistent cache,
-- candidate queue, and atomic versioned price snapshots.

CREATE TABLE IF NOT EXISTS catalog_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_apps (
  version TEXT NOT NULL,
  appid INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  name_zh TEXT,
  aliases TEXT,
  app_type TEXT NOT NULL DEFAULT 'game',
  release_year INTEGER,
  last_modified INTEGER,
  price_change_number INTEGER,
  status TEXT NOT NULL DEFAULT 'identity_only',
  PRIMARY KEY (version, appid)
);

CREATE INDEX IF NOT EXISTS idx_catalog_apps_norm ON catalog_apps (version, name_norm);
CREATE INDEX IF NOT EXISTS idx_catalog_apps_zh ON catalog_apps (version, name_zh);
CREATE INDEX IF NOT EXISTS idx_catalog_apps_appid ON catalog_apps (version, appid);

CREATE TABLE IF NOT EXISTS game_cache (
  cache_key TEXT PRIMARY KEY,
  appid INTEGER NOT NULL,
  region TEXT NOT NULL,
  lang TEXT NOT NULL,
  data_version TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_game_cache_appid ON game_cache (appid, region);

CREATE TABLE IF NOT EXISTS search_cache (
  cache_key TEXT PRIMARY KEY,
  query_norm TEXT NOT NULL,
  region TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS candidate_queue (
  appid INTEGER PRIMARY KEY,
  discovered_name TEXT,
  source TEXT,
  query_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS price_overrides (
  version TEXT NOT NULL,
  appid INTEGER NOT NULL,
  offer_id TEXT NOT NULL,
  region TEXT NOT NULL,
  currency TEXT NOT NULL,
  price_minor INTEGER NOT NULL,
  initial_minor INTEGER,
  discount_percent INTEGER,
  fetched_at TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  promo_ends_at TEXT,
  source_url TEXT NOT NULL,
  PRIMARY KEY (version, offer_id, region)
);

CREATE TABLE IF NOT EXISTS price_refresh_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  refreshed_count INTEGER NOT NULL DEFAULT 0,
  changed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  summary TEXT
);
