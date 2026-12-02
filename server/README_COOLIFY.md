# نشر الخادم على Coolify — Coolify Deployment

> **Status / الحالة:** Stage 2 skeleton — prepared, NOT deployed, NOT tested
> against a live database. The Stage 1 web app does not call this API.

## Overview / نظرة عامة

- Stack: Node.js 20 + Express, PostgreSQL 16, Docker Compose.
- Services: `api` (this code) + `db` (Postgres with a persistent volume).
- Auth is bcryptjs + JWT, marked STAGE 2 in the code. No login is wired into
  the Stage 1 app.

## Environment variables / متغيرات البيئة

Set these in Coolify (Environment Variables) — never commit real values:

| Variable | Description / الوصف |
|---|---|
| `POSTGRES_USER` | Database user |
| `POSTGRES_PASSWORD` | Strong database password |
| `POSTGRES_DB` | Database name (e.g. `aleppo_search`) |
| `JWT_SECRET` | Long random secret for signing tokens — generate fresh per deployment |
| `JWT_EXPIRES_IN` | Token lifetime, e.g. `30d` |
| `CORS_ORIGIN` | Exact origin of the web app (set at deployment time) |
| `PORT` | `3000` |

See `.env.example` for the full list. `DATABASE_URL` is assembled inside
`docker-compose.yml` from the Postgres variables.

## Deploy in Coolify / خطوات النشر

1. In Coolify, create a new **Docker Compose** resource pointing at this
   `server/` directory (repository or uploaded files — decided at deploy time).
2. Add the environment variables above in the resource settings.
3. Deploy. On the **first** start with an empty Postgres volume, Docker runs
   `schema.sql` then `seed.sql` automatically from
   `/docker-entrypoint-initdb.d/`.
4. Verify: `GET /health` returns `{"ok": true, "stage": 2, "wired": false}`.

## Schema / seed on an existing database / قاعدة موجودة

If the Postgres volume already exists (init scripts do not re-run), apply
manually instead:

```bash
psql "$DATABASE_URL" -f schema.sql
psql "$DATABASE_URL" -f seed.sql
```

Edit `seed.sql` before first deployment if the city/area list must change —
it is an editable seed, not an official list.

## First admin / أول مدير

No admin user is seeded. Register normally via `POST /api/auth/register`,
then promote that account in SQL:

```sql
UPDATE users SET is_admin = TRUE WHERE email = 'owner@example.com';
```

Use the real owner email at deployment time.

## Endpoints / الواجهات

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /health` | — | Health check |
| `POST /api/auth/register` | — | Stage 2: create account (bcryptjs hash) |
| `POST /api/auth/login` | — | Stage 2: JWT login |
| `GET /api/profile`, `PUT /api/profile` | JWT | Read/set city & area |
| `GET /api/cities`, `GET /api/cities/:id/areas` | — | Reference data |
| `GET /api/ads?city=&area=` | — | Ads; caller-area ads sort first, `matches_user_area` flag |
| `POST/PUT/DELETE /api/ads` | JWT + admin | Ads CRUD |

## Before going live / قبل التشغيل

- [ ] Fresh `JWT_SECRET` and strong Postgres password set in Coolify.
- [ ] `CORS_ORIGIN` set to the real app origin.
- [ ] `seed.sql` city/area list reviewed.
- [ ] First admin promoted (SQL above).
- [ ] Backups enabled for the Postgres volume in Coolify/Hetzner.
- [ ] Stage 2 app work done: web app calls this API, device-local ads
      panel removed from the public app, server-side ads feed migrated
      (see `STAGE_PLAN.md`).
