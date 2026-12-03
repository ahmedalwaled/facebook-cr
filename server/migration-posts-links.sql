-- Stage 3 follow-up: keep every group link of a merged card on its row.
-- Additive only (IF NOT EXISTS): run once in the facebook-search-db
-- terminal in Coolify, BEFORE redeploying the build that reads/writes it.
-- Do not recreate or drop the table. Until this migration runs, the
-- deployed code keeps serving one link per card from post_url.
ALTER TABLE IF EXISTS app_posts
  ADD COLUMN IF NOT EXISTS links JSONB;
