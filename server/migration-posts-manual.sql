-- Manual posts: the publisher role and the video_url column.
-- Run once via psql against the facebook-search-db database, BEFORE
-- deploying the code that uses them. Safe to run twice: the column is
-- added only if missing, and the role CHECK constraint is dropped and
-- re-created with the same name (existing roles stay valid).
-- This migration only ADDS/EXTENDS: it creates nothing on top of existing
-- objects and deletes no data.
ALTER TABLE app_posts ADD COLUMN IF NOT EXISTS video_url TEXT;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('user', 'manager', 'admin', 'publisher'));
