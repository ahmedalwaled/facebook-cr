-- Migration: add user roles (user / manager / admin) to an existing database.
-- Run once via psql against the facebook-search-db database, BEFORE deploying
-- the code that reads the role column. Safe to run twice.
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

DO $$
BEGIN
  BEGIN
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('user', 'manager', 'admin'));
  EXCEPTION WHEN duplicate_object THEN
    NULL;
  END;
END $$;

-- Existing admins keep admin rights under the new role system.
UPDATE users SET role = 'admin' WHERE is_admin IS TRUE AND role = 'user';
