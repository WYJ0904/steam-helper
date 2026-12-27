-- Task 2: Per-region immutable price snapshot log and materialized summary stats.
-- Strictly records prices observed SINCE tracking started (NEVER claimed as Steam all-time low).

CREATE TABLE IF NOT EXISTS price_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appid INTEGER NOT NULL,
  offer_id TEXT NOT NULL,
  region TEXT NOT NULL,
  currency TEXT NOT NULL,
  price_minor INTEGER NOT NULL,
  initial_minor INTEGER,
  discount_percent INTEGER NOT NULL DEFAULT 0,
  promo_ends_at TEXT,
  source_url TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'steam_live',
  is_estimated INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL,
  UNIQUE (offer_id, region, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_price_snapshots_app_region
  ON price_snapshots (appid, region, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_price_snapshots_offer_region
  ON price_snapshots (offer_id, region, captured_at DESC);

CREATE TABLE IF NOT EXISTS price_history_stats (
  offer_id TEXT NOT NULL,
  region TEXT NOT NULL,
  appid INTEGER NOT NULL,
  currency TEXT NOT NULL,
  tracking_started_at TEXT NOT NULL,
  low_price_minor INTEGER NOT NULL,
  low_recorded_at TEXT NOT NULL,
  high_price_minor INTEGER NOT NULL,
  latest_price_minor INTEGER NOT NULL,
  latest_recorded_at TEXT NOT NULL,
  latest_discount_percent INTEGER NOT NULL DEFAULT 0,
  sample_count INTEGER NOT NULL DEFAULT 1,
  promo_change_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (offer_id, region)
);

CREATE INDEX IF NOT EXISTS idx_price_history_stats_app_region
  ON price_history_stats (appid, region);
