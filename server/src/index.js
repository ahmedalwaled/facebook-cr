// Aleppo Search API — Stage 2 skeleton.
// STAGE 2 ONLY: the Stage 1 static web app does NOT call any endpoint here.
// Auth (register/login) and the profile/ads endpoints are prepared for the
// later Coolify deployment. No credentials are hard-coded; everything secret
// comes from environment variables (see .env.example).
'use strict';

require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { Pool } = require('pg');

const app = express();
// CORS: the web app runs from the hosted Space, a Capacitor shell, or a
// local file, so origins vary. CORS_ORIGIN may be '*' (allow all origins;
// safe here: auth uses Bearer tokens, never cookies) or a comma-separated
// allowlist. Capacitor/localhost origins are always allowed.
const CORS_ORIGIN = (process.env.CORS_ORIGIN || '').trim();
const CORS_ALLOWLIST = new Set(
  CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean),
);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (CORS_ORIGIN === '*') return cb(null, true);
      if (CORS_ALLOWLIST.has(origin)) return cb(null, true);
      if (/^(capacitor|ionic):\/\//.test(origin)) return cb(null, true);
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
      return cb(null, false);
    },
  }),
);
app.use(express.json({ limit: '10mb' })); // 10mb: the posts sync payload carries the whole card set.

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// An idle client that errors must never crash the process: log and continue.
// Without this listener, idle-client errors become unhandled rejections.
pool.on('error', (err) => {
  console.error('idle database client error:', err && err.message ? err.message : err);
});

const JWT_SECRET = process.env.JWT_SECRET || '';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '30d';

function userRole(user) {
  if (!user) return 'user';
  if (user.role) return user.role;
  return user.is_admin ? 'admin' : 'user';
}

function signToken(user) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return jwt.sign(
    { sub: user.id, email: user.email, is_admin: user.is_admin, role: userRole(user) },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN },
  );
}

// Database-unavailable detection: connection failures and Postgres
// "cannot connect / terminating connection" classes. Anything matching
// here gets a generic 503 so callers can retry; nothing internal leaks.
const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
]);

function isDbUnavailable(err) {
  if (!err) return false;
  if (DB_UNAVAILABLE_CODES.has(err.code)) return true;
  return (
    typeof err.message === 'string' &&
    /connection (refused|terminated|timed out)|connect ECONNREFUSED|timeout expired|terminating connection/i.test(
      err.message,
    )
  );
}

// Every handler funnels unexpected errors through here: 503 when the
// database is unreachable, generic 500 otherwise. No internals are leaked.
function sendDbOrServerError(res, err) {
  if (isDbUnavailable(err)) {
    return res.status(503).json({ error: 'service_unavailable' });
  }
  return res.status(500).json({ error: 'server_error' });
}

// Auth middleware (Stage 2). Rejects requests without a valid Bearer token.
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || !JWT_SECRET) return res.status(401).json({ error: 'unauthorized' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch (_err) {
    return res.status(401).json({ error: 'unauthorized' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || userRole(req.user) !== 'admin') {
    return res.status(403).json({ error: 'admin_only' });
  }
  return next();
}

// Managers (ads) and admins. Managers cannot manage users or roles.
function requireManager(req, res, next) {
  if (!req.user || !['manager', 'admin'].includes(userRole(req.user))) {
    return res.status(403).json({ error: 'manager_only' });
  }
  return next();
}

// Publishers (manual posts) plus managers and admins. A publisher sees
// only the manual-post form in /admin and cannot manage ads or users.
function requirePublisher(req, res, next) {
  if (!req.user || !['publisher', 'manager', 'admin'].includes(userRole(req.user))) {
    return res.status(403).json({ error: 'publisher_only' });
  }
  return next();
}

// Manual-post uploads (photos/videos attached by publishers in /admin).
// Files live on the app container's disk under server/uploads and are
// served at /uploads; a redeploy wipes them, while the post text stays
// in the database. A persistent volume is needed for permanent media.
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const UPLOAD_URL_PREFIX = '/facebook-search';
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      cb(null, crypto.randomUUID() + path.extname(file.originalname || '').toLowerCase());
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(
      file.mimetype || '',
    );
    cb(ok ? null : new Error('unsupported_media_type'), ok);
  },
});
// Rows the hourly collector sync must never delete: manual posts, marked
// by this group_id (the collector only ever writes Facebook group ids).
const MANUAL_GROUP_ID = 'manual';

app.get('/health', (_req, res) => res.json({ ok: true, stage: 2, wired: true }));

// ---------------------------------------------------------------------------
// Auth — login only. There is no public registration: the public page has
// no accounts, and admins create accounts (with a role) from /admin.
// ---------------------------------------------------------------------------
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'invalid_credentials' });
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [
      String(email).toLowerCase(),
    ]);
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'invalid_credentials' });
    const ok = await bcrypt.compare(String(password), user.password_hash);
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });
    const { password_hash: _hash, ...safe } = user;
    return res.json({ user: safe, token: signToken(user) });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Profile: the user's chosen city/area (Stage 2)
// ---------------------------------------------------------------------------
app.get('/api/profile', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, email, city, area, role, is_admin, created_at FROM users WHERE id = $1',
      [req.user.sub],
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    return res.json({ user: rows[0] });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.put('/api/profile', requireAuth, async (req, res) => {
  const { city, area } = req.body || {};
  try {
    const { rows } = await pool.query(
      'UPDATE users SET city = $1, area = $2 WHERE id = $3 RETURNING id, email, city, area, role, is_admin, created_at',
      [city || null, area || null, req.user.sub],
    );
    return res.json({ user: rows[0] });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Cities / areas (reference data, seeded from seed.sql)
// ---------------------------------------------------------------------------
app.get('/api/cities', async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, name FROM cities ORDER BY name');
    return res.json({ cities: rows });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.get('/api/cities/:cityId/areas', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, city_id, name FROM areas WHERE city_id = $1 ORDER BY name',
      [req.params.cityId],
    );
    return res.json({ areas: rows });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Ads CRUD. Public read; writes are admin-only (Stage 2).
// GET supports ?city= &area= : ads whose city matches (or that have no city
// set) are returned, ads matching the caller's area sort first and carry
// matches_user_area=true so the app can highlight them with a light frame
// in Stage 2.
// ---------------------------------------------------------------------------
app.get('/api/ads', async (req, res) => {
  const { city, area, active } = req.query;
  try {
    const params = [];
    const conditions = [];
    if (active !== 'all') {
      params.push(true);
      conditions.push(`active = $${params.length}`);
    }
    let cityParam = null;
    if (city) {
      params.push(String(city));
      cityParam = params.length;
      conditions.push(`(city IS NULL OR city = $${cityParam})`);
    }
    params.push(area || null);
    const areaParam = params.length;
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderParts = [
      `($${areaParam}::text IS NOT NULL AND area = $${areaParam}::text) DESC`,
    ];
    if (cityParam) orderParts.push(`(city = $${cityParam}) DESC`);
    orderParts.push('created_at DESC');
    const { rows } = await pool.query(
      `SELECT id, title, text, image_url, link, placement, teaser_text,
              duration_seconds, city, area, active, created_at,
              ($${areaParam}::text IS NOT NULL AND area = $${areaParam}::text) AS matches_user_area
       FROM ads ${where}
       ORDER BY ${orderParts.join(', ')}`,
      params,
    );
    return res.json({ ads: rows });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.post('/api/ads', requireAuth, requireManager, async (req, res) => {
  const a = req.body || {};
  if (!a.title || !['banner', 'card', 'both'].includes(a.placement)) {
    return res.status(400).json({ error: 'title_and_valid_placement_required' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO ads (title, text, image_url, link, placement, teaser_text,
                        duration_seconds, city, area, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        a.title,
        a.text || null,
        a.image_url || null,
        a.link || null,
        a.placement,
        a.teaser_text || null,
        Number(a.duration_seconds) > 0 ? Number(a.duration_seconds) : 10,
        a.city || null,
        a.area || null,
        a.active !== false,
      ],
    );
    return res.status(201).json({ ad: rows[0] });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.put('/api/ads/:id', requireAuth, requireManager, async (req, res) => {
  const a = req.body || {};
  try {
    const { rows } = await pool.query(
      `UPDATE ads SET title = COALESCE($1, title), text = $2, image_url = $3,
              link = $4, placement = COALESCE($5, placement),
              teaser_text = $6, duration_seconds = COALESCE($7, duration_seconds),
              city = $8, area = $9, active = COALESCE($10, active)
       WHERE id = $11 RETURNING *`,
      [
        a.title || null,
        a.text || null,
        a.image_url || null,
        a.link || null,
        a.placement || null,
        a.teaser_text || null,
        a.duration_seconds ? Number(a.duration_seconds) : null,
        a.city || null,
        a.area || null,
        typeof a.active === 'boolean' ? a.active : null,
        req.params.id,
      ],
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    return res.json({ ad: rows[0] });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.delete('/api/ads/:id', requireAuth, requireManager, async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM ads WHERE id = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'not_found' });
    return res.status(204).send();
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Admin: user creation, user list and role assignment (admin only).
// Roles: user, manager, admin, publisher. A manager may manage ads; a
// publisher may only submit manual posts; only an admin may manage
// users/roles. Accounts are created here — never by public registration.
// ---------------------------------------------------------------------------
app.post('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const { email, password, role } = req.body || {};
  if (!email || !password || String(password).length < 8) {
    return res.status(400).json({ error: 'email_and_password_required' });
  }
  if (!['user', 'manager', 'admin', 'publisher'].includes(role)) {
    return res.status(400).json({ error: 'invalid_role' });
  }
  try {
    const passwordHash = await bcrypt.hash(String(password), 12);
    const { rows } = await pool.query(
      'INSERT INTO users (email, password_hash, role, is_admin) VALUES ($1, $2, $3, ($3 = $4)) RETURNING id, email, city, area, role, is_admin, created_at',
      [String(email).toLowerCase(), passwordHash, role, 'admin'],
    );
    return res.status(201).json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'email_taken' });
    // 23514: the role CHECK constraint still predates the publisher role —
    // run the migration-posts-manual migration, then retry.
    if (err.code === '23514') return res.status(400).json({ error: 'invalid_role' });
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Posts — the public app reads its cards from the database (Stage 3).
// GET /api/posts is a public read, newest-first. POST /api/posts/sync
// replaces the whole set in one transaction and is protected by a shared
// secret (SYNC_SECRET env, sent as X-Sync-Secret); it stays disabled
// (503) while no secret is configured, so the table can never be written
// without one. The sync payload uses the collector's card shape; only the
// short verified summary/description is stored — never full post text,
// never phone numbers (the collector strips those before sync).
// ---------------------------------------------------------------------------
const SYNC_SECRET = process.env.SYNC_SECRET || '';

function cardToRow(c) {
  const links = Array.isArray(c.links) ? c.links : [];
  const first = links[0] || {};
  const url = typeof first.url === 'string' ? first.url : '';
  const groupMatch = /\/groups\/(\d+)/.exec(url);
  return {
    post_id: String(c.id),
    group_id: groupMatch ? groupMatch[1] : null,
    group_name: typeof first.group === 'string' ? first.group : null,
    summary: typeof c.summary === 'string' ? c.summary : '',
    text: typeof c.description === 'string' ? c.description : null,
    category: typeof c.category === 'string' ? c.category : null,
    condition: typeof c.condition === 'string' ? c.condition : null,
    price_text: null,
    image_url: typeof c.media_url === 'string' ? c.media_url : null,
    post_url: url || null,
    photo_only: c.photo_only === true,
    city: typeof c.city === 'string' ? c.city : null,
    posted_at: c.created ? new Date(c.created) : null,
    links: links.map((l) => ({
      group: typeof l.group === 'string' ? l.group : null,
      url: typeof l.url === 'string' ? l.url : null,
    })).filter((l) => l.url),
  };
}

app.get('/api/posts', async (_req, res) => {
  try {
    const baseCols = `post_id, group_id, group_name, summary, text, category,
              condition, price_text, image_url, post_url, photo_only, city,
              posted_at`;
    const orderBy = 'ORDER BY posted_at DESC NULLS LAST, post_id DESC';
    let rows;
    try {
      // The video_url and links columns are optional: each exists only
      // after its migration runs. Fall back stepwise so a redeploy can
      // never break this read.
      ({ rows } = await pool.query(
        `SELECT ${baseCols}, video_url, links FROM app_posts ${orderBy}`,
      ));
    } catch (err) {
      if (err.code !== '42703') throw err;
      try {
        ({ rows } = await pool.query(
          `SELECT ${baseCols}, links FROM app_posts ${orderBy}`,
        ));
      } catch (err2) {
        if (err2.code !== '42703') throw err2;
        ({ rows } = await pool.query(`SELECT ${baseCols} FROM app_posts ${orderBy}`));
        rows.forEach((r) => { r.links = null; });
      }
      rows.forEach((r) => { r.video_url = null; });
    }
    const cards = rows.map((r) => {
      const storedLinks = Array.isArray(r.links)
        ? r.links.filter((l) => l && typeof l.url === 'string')
        : [];
      return {
        id: r.post_id,
        summary: r.summary,
        description: r.text,
        category: r.category,
        condition: r.condition,
        photo_only: r.photo_only,
        created: r.posted_at ? new Date(r.posted_at).toISOString() : null,
        city: r.city,
        media_url: r.image_url,
        video_url: r.video_url || null,
        manual: r.group_id === MANUAL_GROUP_ID,
        links: storedLinks.length
          ? storedLinks
          : (r.post_url ? [{ group: r.group_name, url: r.post_url }] : []),
      };
    });
    return res.json({ cards, generated_at: new Date().toISOString() });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

// Manual posts (Stage 3b): a publisher, manager or admin submits a post
// from /admin (text, optional photo, optional video). It is inserted
// directly into app_posts, so it appears on the public page immediately,
// and the hourly collector sync preserves it (group_id 'manual') instead
// of replacing it. Manual posts never expire with the 7-day prune, and
// the public page exempts them from the 72-hour hide.
app.post('/api/posts/manual', requireAuth, requirePublisher, (req, res) => {
  upload.fields([
    { name: 'photo', maxCount: 1 },
    { name: 'video', maxCount: 1 },
  ])(req, res, async (err) => {
    if (err) {
      return res.status(400).json({
        error: err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'unsupported_media_type',
      });
    }
    const text = String((req.body && req.body.text) || '').trim();
    const photo = req.files && req.files.photo && req.files.photo[0];
    const video = req.files && req.files.video && req.files.video[0];
    if (!text && !photo && !video) {
      return res.status(400).json({ error: 'post_content_required' });
    }
    const postId = `manual-${crypto.randomUUID()}`;
    const summary = text ? text.slice(0, 120) : (photo ? 'منشور بصورة' : 'منشور بفيديو');
    const photoOnly = !text && !video;
    const imageUrl = photo ? `${UPLOAD_URL_PREFIX}/uploads/${photo.filename}` : null;
    const videoUrl = video ? `${UPLOAD_URL_PREFIX}/uploads/${video.filename}` : null;
    try {
      // video_url exists only after the migration-posts-manual migration;
      // fall back without it so the endpoint never breaks on an
      // unmigrated database.
      let row;
      try {
        ({ rows: [row] } = await pool.query(
          `INSERT INTO app_posts (post_id, group_id, group_name, summary, text, category, condition, price_text, image_url, video_url, post_url, photo_only, city, posted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
           RETURNING post_id, summary`,
          [postId, MANUAL_GROUP_ID, 'منشور يدوي', summary, text || null, 'منشور', '',
            null, imageUrl, videoUrl, null, photoOnly, 'حلب'],
        ));
      } catch (e2) {
        if (e2.code !== '42703') throw e2;
        ({ rows: [row] } = await pool.query(
          `INSERT INTO app_posts (post_id, group_id, group_name, summary, text, category, condition, price_text, image_url, post_url, photo_only, city, posted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
           RETURNING post_id, summary`,
          [postId, MANUAL_GROUP_ID, 'منشور يدوي', summary, text || null, 'منشور', '',
            null, imageUrl, null, photoOnly, 'حلب'],
        ));
      }
      return res.status(201).json({ post: { id: row.post_id, summary: row.summary } });
    } catch (err2) {
      return sendDbOrServerError(res, err2);
    }
  });
});

app.post('/api/posts/sync', async (req, res) => {
  if (!SYNC_SECRET) return res.status(503).json({ error: 'sync_not_configured' });
  const provided = req.headers['x-sync-secret'] || '';
  const a = Buffer.from(String(provided));
  const b = Buffer.from(SYNC_SECRET);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const cards = req.body && Array.isArray(req.body.cards) ? req.body.cards : null;
  if (!cards) return res.status(400).json({ error: 'cards_required' });
  const client = await pool.connect();
  // The links column is optional: it exists only after the
  // migration-posts-links migration runs. Sync with it when present, and
  // retry without it on an undefined-column error, so a redeploy can never
  // break publishing.
  async function insertAll(includeLinks) {
    await client.query('BEGIN');
    // Manual posts (group_id 'manual') are owned by publishers, not the
    // collector: the sync replaces only the collector's rows, never them.
    await client.query(`DELETE FROM app_posts WHERE group_id IS DISTINCT FROM $1`, [MANUAL_GROUP_ID]);
    for (const c of cards) {
      const r = cardToRow(c);
      if (!r.post_id || !r.posted_at || Number.isNaN(r.posted_at.getTime())) continue;
      const cols = ['post_id', 'group_id', 'group_name', 'summary', 'text',
        'category', 'condition', 'price_text', 'image_url', 'post_url',
        'photo_only', 'city', 'posted_at'];
      const vals = [r.post_id, r.group_id, r.group_name, r.summary, r.text,
        r.category, r.condition, r.price_text, r.image_url, r.post_url,
        r.photo_only, r.city, r.posted_at];
      if (includeLinks) {
        cols.push('links');
        vals.push(JSON.stringify(r.links));
      }
      const placeholders = vals.map((_, i) => (i === vals.length - 1 && includeLinks ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(',');
      await client.query(
        `INSERT INTO app_posts (${cols.join(', ')}) VALUES (${placeholders})`,
        vals,
      );
    }
    // Pruning parity with the collector file: keep 7 days, except manual
    // posts, which never expire with the collector's pruning.
    await client.query(`DELETE FROM app_posts WHERE posted_at < now() - interval '7 days' AND group_id IS DISTINCT FROM $1`, [MANUAL_GROUP_ID]);
    await client.query('COMMIT');
  }
  try {
    try {
      await insertAll(true);
    } catch (err) {
      if (err.code !== '42703') throw err;
      await client.query('ROLLBACK').catch(() => {});
      await insertAll(false);
    }
    const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM app_posts');
    return res.json({ ok: true, count: rows[0].n });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return sendDbOrServerError(res, err);
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// Visit + interaction analytics (privacy-minimal). Tables are created by
// migration-visits.sql: page_visits (one row per session page load) and
// interaction_events (open/favorite/share/search). No raw IPs, no phone
// numbers, no post text: a visitor is identified only by a SHA-256 hash
// of IP + user-agent, used for unique-visitor counts. Reads tolerate a
// database where the migration has not run yet: a missing table (42P01)
// returns zeros/empty lists instead of a 500, the same tolerance pattern
// as the optional video_url/links columns above.
// ---------------------------------------------------------------------------
const TRACK_EVENT_TYPES = new Set(['open', 'favorite', 'share', 'search']);

function visitorHash(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.ip || (req.socket && req.socket.remoteAddress) || '';
  const ua = String(req.headers['user-agent'] || '');
  return crypto.createHash('sha256').update(`${ip}\n${ua}`).digest('hex');
}

function statsEmpty() {
  return {
    visits: { today: 0, last7: 0, last30: 0, all: 0 },
    unique: { today: 0, last7: 0, last30: 0, all: 0 },
    daily: [],
    events: { open: 0, favorite: 0, share: 0, search: 0 },
    topPosts: [],
  };
}

app.post('/api/track/visit', async (req, res) => {
  const path = typeof (req.body && req.body.path) === 'string'
    ? String(req.body.path).slice(0, 255)
    : '/';
  try {
    await pool.query(
      'INSERT INTO page_visits (visitor_hash, path) VALUES ($1, $2)',
      [visitorHash(req), path],
    );
    return res.status(204).send();
  } catch (err) {
    // Migration not run yet: stay silent so the public page never breaks.
    if (err.code === '42P01') return res.status(204).send();
    return sendDbOrServerError(res, err);
  }
});

app.post('/api/track/event', async (req, res) => {
  const body = req.body || {};
  if (!TRACK_EVENT_TYPES.has(body.type)) return res.status(204).send();
  const postId = (typeof body.post_id === 'string' || typeof body.post_id === 'number')
    ? String(body.post_id).slice(0, 64)
    : null;
  try {
    await pool.query(
      'INSERT INTO interaction_events (visitor_hash, event_type, post_id) VALUES ($1, $2, $3)',
      [visitorHash(req), body.type, postId],
    );
    return res.status(204).send();
  } catch (err) {
    if (err.code === '42P01') return res.status(204).send();
    return sendDbOrServerError(res, err);
  }
});

app.get('/api/admin/stats', requireAuth, requireManager, async (_req, res) => {
  // "Today" is the calendar day in Asia/Riyadh, the panel's timezone.
  const todayStart = `(now() AT TIME ZONE 'Asia/Riyadh')::date AT TIME ZONE 'Asia/Riyadh'`;
  try {
    const [visitRows, dailyRows, eventRows, topRows] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE created_at >= ${todayStart})::int AS today,
           COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS last7,
           COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS last30,
           COUNT(*)::int AS all,
           COUNT(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${todayStart})::int AS unique_today,
           COUNT(DISTINCT visitor_hash) FILTER (WHERE created_at >= now() - interval '7 days')::int AS unique_last7,
           COUNT(DISTINCT visitor_hash) FILTER (WHERE created_at >= now() - interval '30 days')::int AS unique_last30,
           COUNT(DISTINCT visitor_hash)::int AS unique_all
         FROM page_visits`,
      ),
      pool.query(
        `SELECT to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD') AS day,
                COUNT(*)::int AS visits,
                COUNT(DISTINCT visitor_hash)::int AS uniques
         FROM page_visits
         WHERE created_at >= ${todayStart} - interval '29 days'
         GROUP BY 1 ORDER BY 1`,
      ),
      pool.query(
        'SELECT event_type, COUNT(*)::int AS n FROM interaction_events GROUP BY 1',
      ),
      pool.query(
        `SELECT e.post_id, COUNT(*)::int AS opens, MAX(p.summary) AS title
         FROM interaction_events e
         LEFT JOIN app_posts p ON p.post_id = e.post_id
         WHERE e.event_type = 'open' AND e.post_id IS NOT NULL
         GROUP BY e.post_id ORDER BY opens DESC, e.post_id LIMIT 10`,
      ),
    ]);
    const v = visitRows.rows[0] || {};
    const events = { open: 0, favorite: 0, share: 0, search: 0 };
    eventRows.rows.forEach((r) => {
      if (Object.prototype.hasOwnProperty.call(events, r.event_type)) events[r.event_type] = r.n;
    });
    return res.json({
      visits: { today: v.today || 0, last7: v.last7 || 0, last30: v.last30 || 0, all: v.all || 0 },
      unique: {
        today: v.unique_today || 0,
        last7: v.unique_last7 || 0,
        last30: v.unique_last30 || 0,
        all: v.unique_all || 0,
      },
      daily: dailyRows.rows,
      events,
      topPosts: topRows.rows.map((r) => ({
        post_id: r.post_id,
        title: r.title || null,
        opens: r.opens,
      })),
    });
  } catch (err) {
    if (err.code === '42P01') return res.json(statsEmpty());
    return sendDbOrServerError(res, err);
  }
});

// An admin cannot change their own role here.
// ---------------------------------------------------------------------------
app.get('/api/admin/users', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, email, city, area, role, is_admin, created_at FROM users ORDER BY created_at ASC',
    );
    return res.json({ users: rows });
  } catch (err) {
    return sendDbOrServerError(res, err);
  }
});

app.put('/api/admin/users/:id/role', requireAuth, requireAdmin, async (req, res) => {
  const { role } = req.body || {};
  if (!['user', 'manager', 'admin', 'publisher'].includes(role)) {
    return res.status(400).json({ error: 'invalid_role' });
  }
  if (String(req.params.id) === String(req.user.sub)) {
    return res.status(400).json({ error: 'cannot_change_own_role' });
  }
  try {
    const { rows } = await pool.query(
      'UPDATE users SET role = $1, is_admin = ($1 = $2) WHERE id = $3 RETURNING id, email, city, area, role, is_admin, created_at',
      [role, 'admin', req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    return res.json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23514') return res.status(400).json({ error: 'invalid_role' });
    return sendDbOrServerError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Served web interfaces (same origin as the API, under the /facebook-search
// path prefix stripped by the proxy): the public app at / and the isolated
// admin dashboard at /admin. API routes above take precedence.
// ---------------------------------------------------------------------------
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC_DIR, { index: false }));
app.use('/uploads', express.static(UPLOAD_DIR));
app.get('/', (_req, res, next) => {
  const file = path.join(PUBLIC_DIR, 'index.html');
  if (fs.existsSync(file)) return res.sendFile(file);
  return next();
});
app.get('/admin', (_req, res, next) => {
  const file = path.join(PUBLIC_DIR, 'admin.html');
  if (fs.existsSync(file)) return res.sendFile(file);
  return next();
});

// Global error handler: anything that escapes a handler still returns a
// generic JSON error and never crashes the process or leaks internals.
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  return sendDbOrServerError(res, err);
});

// Admin note: the web control panel for ads management lives in the app in
// Stage 1 (device-local). In Stage 2 it should call the endpoints above and
// the device-local panel must be removed from the public app (see
// STAGE_PLAN.md). No admin UI is included in this skeleton.

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`aleppo-search-api listening on :${port} (Stage 2 skeleton)`);
});
