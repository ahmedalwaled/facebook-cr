-- Visit + interaction analytics: privacy-minimal counters for the control panel.
-- Run once via psql against the facebook-search-db database, BEFORE
-- deploying the code that reads them (the code tolerates missing tables
-- and returns zeros until this runs, so the order is not critical, but
-- visits before the migration are not counted retroactively).
-- This migration only ADDS new tables: it creates nothing on top of
-- existing objects and deletes no data. Safe to run twice.
-- No raw IPs, no phone numbers, no post text: visitors are identified
-- only by a SHA-256 hash of IP + user-agent, computed by the server.

CREATE TABLE IF NOT EXISTS page_visits (
  id           BIGSERIAL PRIMARY KEY,
  visitor_hash TEXT NOT NULL,
  path         TEXT NOT NULL DEFAULT '/',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS interaction_events (
  id           BIGSERIAL PRIMARY KEY,
  visitor_hash TEXT NOT NULL,
  event_type   TEXT NOT NULL CHECK (event_type IN ('open', 'favorite', 'share', 'search')),
  post_id      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_page_visits_created_at ON page_visits (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_interaction_events_type_post ON interaction_events (event_type, post_id);
CREATE INDEX IF NOT EXISTS idx_interaction_events_created_at ON interaction_events (created_at DESC);
