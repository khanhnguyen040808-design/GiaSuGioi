const MAX_BODY_BYTES = 500_000;
const BOARD_RE = /^[a-z0-9_-]{1,40}$/i;
const ASSET_PATHS = new Set(['/index.html', '/style.css', '/logic.js', '/app.js', '/manifest.json', '/sw.js', '/icon-180.png']);
const CACHE_TTL_MS = 60_000;
const APP_VERSION = '1.2.0';
const APP_VERSION_NOTES = 'Thêm Môn học cố định: chỉnh giờ/thứ 1 lần tự áp dụng cho tất cả các tuần và gom lịch học cũ bị lệch giờ.';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Board-Pin',
};

// In-memory isolate cache for static assets stored in D1 (avoids repeated DB reads on warm isolates).
const assetCache = new Map();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function getBoardId(url) {
  const raw = (url.searchParams.get('board') || 'main').trim().toLowerCase();
  if (!BOARD_RE.test(raw)) return null;
  return raw;
}

async function hashPin(boardId, pin) {
  if (!pin) return '';
  const bytes = new TextEncoder().encode(`giasu:${boardId}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function emptyBoardData() {
  return { students: [], courses: [], sessions: [], payments: {}, adjustments: {}, monthlyRates: {} };
}

function validateBoardData(data) {
  if (!data || typeof data !== 'object') return false;
  if (!Array.isArray(data.students) || !Array.isArray(data.sessions)) return false;
  if (data.courses !== undefined && !Array.isArray(data.courses)) return false;
  if (data.payments !== undefined && (typeof data.payments !== 'object' || data.payments === null)) return false;
  if (data.adjustments !== undefined && (typeof data.adjustments !== 'object' || data.adjustments === null)) return false;
  if (data.monthlyRates !== undefined && (typeof data.monthlyRates !== 'object' || data.monthlyRates === null)) return false;
  return true;
}

async function loadAsset(env, assetPath) {
  const cached = assetCache.get(assetPath);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.row;
  const row = await env.DB
    .prepare('SELECT content_type, body FROM static_assets WHERE path = ?')
    .bind(assetPath)
    .first();
  if (row) assetCache.set(assetPath, { ts: Date.now(), row });
  return row;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === 'OPTIONS' && path.startsWith('/api/')) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const assetKey = path === '/' ? '/index.html' : path;
      if (request.method === 'GET' && ASSET_PATHS.has(assetKey)) {
        const asset = await loadAsset(env, assetKey);
        if (!asset) return new Response('Asset not found', { status: 404 });
        const body = asset.content_type.startsWith('image/')
          ? Uint8Array.from(atob(asset.body), (c) => c.charCodeAt(0))
          : asset.body;
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': asset.content_type,
            'Cache-Control': assetKey === '/sw.js' ? 'no-cache, no-store' : 'no-cache',
            'X-Content-Type-Options': 'nosniff',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }

      if (path === '/api/app-version' && request.method === 'GET') {
        return json({
          ok: true,
          version: APP_VERSION,
          notes: APP_VERSION_NOTES,
          assets: ['/index.html', '/style.css', '/logic.js', '/app.js'],
        });
      }

      if (path === '/api/health' && request.method === 'GET') {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return json({ ok: true, storage: 'cloudflare-d1' });
      }

      if (path === '/api/state') {
        const boardId = getBoardId(url);
        if (!boardId) return json({ ok: false, error: 'Mã sổ không hợp lệ.' }, 400);

        const pin = (request.headers.get('X-Board-Pin') || '').trim();
        const pinHash = await hashPin(boardId, pin);

        if (request.method === 'GET') {
          const row = await env.DB
            .prepare('SELECT data, version, edit_pin_hash, view_pin_hash, updated_at FROM boards WHERE board_id = ?')
            .bind(boardId)
            .first();

          if (!row) {
            return json({
              ok: true,
              boardId,
              role: 'editor',
              protected: false,
              version: 0,
              data: emptyBoardData(),
            });
          }

          const hasEditPin = Boolean(row.edit_pin_hash);
          const hasViewPin = Boolean(row.view_pin_hash);
          let role = 'editor';

          if (hasEditPin) {
            if (pinHash && pinHash === row.edit_pin_hash) {
              role = 'editor';
            } else if (hasViewPin) {
              if (pinHash && pinHash === row.view_pin_hash) {
                role = 'viewer';
              } else {
                return json({ ok: false, requirePin: true, error: 'Sổ này cần mã PIN để xem hoặc sửa.' }, 401);
              }
            } else {
              role = 'viewer';
            }
          }

          let parsed = emptyBoardData();
          try {
            parsed = JSON.parse(row.data);
          } catch {
            parsed = emptyBoardData();
          }

          return json({
            ok: true,
            boardId,
            role,
            protected: hasEditPin,
            version: Number(row.version) || 1,
            updatedAt: row.updated_at,
            data: parsed,
          });
        }

        if (request.method === 'PUT') {
          const rawText = await request.text();
          if (rawText.length > MAX_BODY_BYTES) {
            return json({ ok: false, error: 'Dữ liệu vượt quá giới hạn 500KB.' }, 413);
          }

          let body;
          try {
            body = JSON.parse(rawText);
          } catch {
            return json({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, 400);
          }

          if (!validateBoardData(body?.data)) {
            return json({ ok: false, error: 'Cấu trúc dữ liệu không hợp lệ.' }, 400);
          }

          const baseVersion = Number(body.baseVersion);
          const now = new Date().toISOString();
          const serialized = JSON.stringify({
            students: body.data.students,
            courses: body.data.courses || [],
            sessions: body.data.sessions,
            payments: body.data.payments || {},
            adjustments: body.data.adjustments || {},
            monthlyRates: body.data.monthlyRates || {},
          });

          const existing = await env.DB
            .prepare('SELECT version, edit_pin_hash FROM boards WHERE board_id = ?')
            .bind(boardId)
            .first();

          if (!existing) {
            await env.DB
              .prepare('INSERT INTO boards (board_id, data, version, edit_pin_hash, view_pin_hash, updated_at) VALUES (?, ?, 1, "", "", ?)')
              .bind(boardId, serialized, now)
              .run();
            return json({ ok: true, version: 1, updatedAt: now });
          }

          if (existing.edit_pin_hash && pinHash !== existing.edit_pin_hash) {
            return json({ ok: false, error: 'Sai mã chỉnh sửa (Edit PIN).' }, 403);
          }

          if (Number.isFinite(baseVersion) && baseVersion >= 0 && baseVersion !== Number(existing.version)) {
            return json({ ok: false, conflict: true, currentVersion: Number(existing.version) }, 409);
          }

          const nextVersion = Number(existing.version) + 1;
          const upd = await env.DB
            .prepare('UPDATE boards SET data = ?, version = ?, updated_at = ? WHERE board_id = ? AND version = ?')
            .bind(serialized, nextVersion, now, boardId, existing.version)
            .run();

          if (!upd.meta || upd.meta.changes === 0) {
            return json({ ok: false, conflict: true }, 409);
          }

          return json({ ok: true, version: nextVersion, updatedAt: now });
        }

        return json({ ok: false, error: 'Method not allowed' }, 405);
      }

      if (path === '/api/pins' && request.method === 'PUT') {
        const boardId = getBoardId(url);
        if (!boardId) return json({ ok: false, error: 'Mã sổ không hợp lệ.' }, 400);

        const currentPin = (request.headers.get('X-Board-Pin') || '').trim();
        const currentPinHash = await hashPin(boardId, currentPin);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') {
          return json({ ok: false, error: 'Dữ liệu không hợp lệ.' }, 400);
        }

        const newEditPin = String(body.editPin || '').trim();
        const newViewPin = String(body.viewPin || '').trim();
        const newEditHash = await hashPin(boardId, newEditPin);
        const newViewHash = newEditPin ? await hashPin(boardId, newViewPin) : '';
        const now = new Date().toISOString();

        const existing = await env.DB
          .prepare('SELECT edit_pin_hash FROM boards WHERE board_id = ?')
          .bind(boardId)
          .first();

        if (!existing) {
          await env.DB
            .prepare('INSERT INTO boards (board_id, data, version, edit_pin_hash, view_pin_hash, updated_at) VALUES (?, ?, 1, ?, ?, ?)')
            .bind(boardId, JSON.stringify(emptyBoardData()), newEditHash, newViewHash, now)
            .run();
          return json({ ok: true, protected: Boolean(newEditHash) });
        }

        if (existing.edit_pin_hash && currentPinHash !== existing.edit_pin_hash) {
          return json({ ok: false, error: 'Cần nhập đúng mã chỉnh sửa hiện tại để đổi khóa.' }, 403);
        }

        await env.DB
          .prepare('UPDATE boards SET edit_pin_hash = ?, view_pin_hash = ?, updated_at = ? WHERE board_id = ?')
          .bind(newEditHash, newViewHash, now, boardId)
          .run();

        return json({ ok: true, protected: Boolean(newEditHash) });
      }

      return new Response('Not Found', { status: 404 });
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', path, message: String(err) }));
      return json({ ok: false, error: 'Lỗi máy chủ nội bộ.' }, 500);
    }
  },
};
