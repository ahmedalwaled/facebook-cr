-- Stage 3: columns the posts sync needs on the EXISTING app_posts table.
-- Additive only (IF NOT EXISTS): run once in the facebook-search-db
-- terminal in Coolify, before redeploying the build that adds /api/posts.
-- Do not recreate or drop the table: it may already hold data.
ALTER TABLE IF EXISTS app_posts
  ADD COLUMN IF NOT EXISTS photo_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS app_posts
  ADD COLUMN IF NOT EXISTS city TEXT;
