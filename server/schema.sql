-- Aleppo Search — PostgreSQL schema (Stage 2 skeleton).
-- Run once against the database, then run seed.sql.
-- All identifiers are ASCII; Arabic names live in data rows (seed.sql).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS cities (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS areas (
  id          SERIAL PRIMARY KEY,
  city_id     INTEGER NOT NULL REFERENCES cities (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (city_id, name)
);

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  city          TEXT,
  area          TEXT,
  is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'manager', 'admin', 'publisher')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ads (
  id               SERIAL PRIMARY KEY,
  title            TEXT NOT NULL,
  text             TEXT,
  image_url        TEXT,
  link             TEXT,
  placement        TEXT NOT NULL CHECK (placement IN ('banner', 'card', 'both')),
  teaser_text      TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 10 CHECK (duration_seconds > 0),
  city             TEXT,
  area             TEXT,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mirror of the Stage 1 card feed, for the future server-side feed (Stage 2).
-- post_id is the Facebook post id; group_id is the Facebook group id.
CREATE TABLE IF NOT EXISTS app_posts (
  id          BIGSERIAL PRIMARY KEY,
  post_id     TEXT NOT NULL UNIQUE,
  group_id    TEXT,
  group_name  TEXT,
  summary     TEXT,
  text        TEXT,
  category    TEXT,
  condition   TEXT,
  price_text  TEXT,
  image_url   TEXT,
  video_url   TEXT,
  post_url    TEXT,
  posted_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ads_active_area ON ads (active, area);
CREATE INDEX IF NOT EXISTS idx_app_posts_posted_at ON app_posts (posted_at DESC);

-- Privacy-minimal visit + interaction analytics for the control panel
-- (see migration-visits.sql). No raw IPs, no phone numbers, no post
-- text: visitors are identified only by a SHA-256 hash of IP +
-- user-agent, computed by the server.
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
