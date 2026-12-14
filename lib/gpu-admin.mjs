import { getGpuUser } from './gpu-access.mjs';
import { gpuIdsFromMask } from './gpu-api.mjs';
import { GpuUsageQueryError, listGpuUsage } from './gpu-usage.mjs';

const DAY = 24 * 60 * 60 * 1_000;
const MEMBERSHIP_TTL = 5 * 60 * 1_000;
const PAGE_SIZE = 50;
const MAX_TAG_LENGTH = 60;
const MAX_TAG_BODY_BYTES = 2_048;
const CONTROL = /[\p{Cc}\p{Cf}]/u;

class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function methodNotAllowed(allowed) {
  return reply({ error: 'この操作には対応していません。' }, 405, { Allow: allowed });
}

async function listMembers(db) {
  const { results } = await db.prepare(`
    SELECT m.username, t.tag FROM gpu_access_members AS m
    JOIN gpu_access_inventory AS i ON i.slot = 1
    LEFT JOIN gpu_member_tags AS t ON t.uid = m.uid AND t.username = m.username
    WHERE i.synced_at > ?
    ORDER BY m.username COLLATE NOCASE, m.username
  `).bind(Date.now() - MEMBERSHIP_TTL).all();
  return { members: results };
}

async function readTagChange(request) {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new AdminError(415, '所属タグをJSON形式で送信してください。');
  if (!request.body || Number(request.headers.get('Content-Length')) > MAX_TAG_BODY_BYTES) {
    throw new AdminError(400, '所属タグの入力内容をご確認ください。');
  }

  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_TAG_BODY_BYTES);
  let length = 0;
  let body;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) {
        await reader.cancel().catch(() => {});
        throw new AdminError(400, '所属タグの入力内容をご確認ください。');
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } catch (error) {
    if (error instanceof AdminError) throw error;
    throw new AdminError(400, '所属タグの入力内容をご確認ください。');
  } finally {
    reader.releaseLock();
  }

  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 ||
      typeof body.username !== 'string' || !body.username || body.username.length > 128 ||
      CONTROL.test(body.username) || (body.tag !== null && typeof body.tag !== 'string')) {
    throw new AdminError(400, 'GPUサーバーのアカウント名と所属タグをご確認ください。');
  }
  const tag = body.tag?.trim() || null;
  if (tag && ([...tag].length > MAX_TAG_LENGTH || CONTROL.test(tag))) {
    throw new AdminError(400, '所属タグは1行に60文字以内で入力してください。');
  }
  return { username: body.username, tag };
}

async function saveTag(db, request, origin) {
  if (request.headers.get('Origin') !== origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    throw new AdminError(403, '管理者画面から操作してください。');
  }
  const { username, tag } = await readTagChange(request);
  const member = await db.prepare(`
    INSERT INTO gpu_member_tags (uid, username, tag)
    SELECT m.uid, m.username, ? FROM gpu_access_members AS m
    JOIN gpu_access_inventory AS i ON i.slot = 1
    WHERE m.username = ? AND i.synced_at > ?
    ON CONFLICT (uid, username) DO UPDATE SET tag = excluded.tag
    RETURNING username, tag
  `).bind(tag, username, Date.now() - MEMBERSHIP_TTL).first();
  if (!member) throw new AdminError(404, '現在のGPUサーバー利用者一覧にこのアカウントが見つかりません。');
  return { member };
}

function parseCursor(cursor, now) {
  if (cursor === null) return [now + 1, 0];
  if (/^[a-zA-Z0-9]{1,64}$/.test(cursor)) {
    try {
      const decoded = atob(cursor);
      if (/^\d+:\d+$/.test(decoded)) {
        const parts = decoded.split(':').map(Number);
        if (parts.every((part) => Number.isSafeInteger(part) && part > 0)) return parts;
      }
    } catch {
      // Reject cursors that cannot be decoded.
    }
  }
  throw new AdminError(400, '履歴の続きを取得できません。最初から表示してください。');
}

async function listReservations(db, params) {
  const days = params.get('days') ?? '7';
  if (!['7', '30', '90', 'all'].includes(days)) {
    throw new AdminError(400, '表示期間は7日・30日・90日・全期間から選んでください。');
  }
  const now = Date.now();
  const cutoff = days === 'all' ? 0 : now - Number(days) * DAY;
  const [beforeAt, beforeId] = parseCursor(params.get('before'), now);
  const { results } = await db.prepare(`
    SELECT id, at, username, tag, action, title, start_at, end_at, gpu_mask
    FROM gpu_reservation_audit
    WHERE at >= ? AND (at, id) < (?, ?)
    ORDER BY at DESC, id DESC
    LIMIT ?
  `).bind(cutoff, beforeAt, beforeId, PAGE_SIZE + 1).all();

  const page = results.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    entries: page.map((row) => ({
      at: new Date(row.at).toISOString(),
      username: row.username,
      tag: row.tag,
      action: row.action,
      title: row.title,
      start: new Date(row.start_at).toISOString(),
      end: new Date(row.end_at).toISOString(),
      gpus: gpuIdsFromMask(row.gpu_mask),
    })),
    nextCursor: results.length > PAGE_SIZE ? btoa(`${last.at}:${last.id}`).replace(/=+$/, '') : null,
  };
}

export async function handleGpuAdmin(request, db, settings) {
  try {
    if (!db) throw new AdminError(503, '管理用データベースに接続できません。');
    const user = await getGpuUser(request, db, settings);
    if (!user) throw new AdminError(401, '管理者としてログインしてください。');
    if (user.kind !== 'owner') throw new AdminError(403, 'この操作は管理者のみ利用できます。');

    const url = new URL(request.url);
    const action = url.pathname.split('/').filter(Boolean).at(-1);
    if (action === 'members') {
      if (request.method === 'GET') return reply(await listMembers(db));
      if (request.method === 'PUT') return reply(await saveTag(db, request, url.origin));
      return methodNotAllowed('GET, PUT');
    }
    if (action === 'reservations' || action === 'usage') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      const list = action === 'reservations' ? listReservations : listGpuUsage;
      return reply(await list(db, url.searchParams));
    }
    return reply({ error: '指定された画面が見つかりません。' }, 404);
  } catch (error) {
    if (error instanceof AdminError) return reply({ error: error.message }, error.status);
    if (error instanceof GpuUsageQueryError) return reply({ error: error.message }, 400);
    return reply({ error: '管理データの処理に失敗しました。しばらくしてから再度お試しください。' }, 500);
  }
}
