import { getGpuUser } from './gpu-access.mjs';

const GPU_COUNT = 8;
const MAX_CONFLICTS = 24;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const JST_OFFSET = 9 * 60 * MINUTE;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_PATTERN = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.(\d{3}))?)?Z$/;
const USER_DEPARTMENT_TAG = `(
  SELECT t.tag FROM gpu_access_members AS m
  JOIN gpu_member_tags AS t ON t.uid = m.uid AND t.username = m.username
  WHERE m.username = ? AND (? = 'owner' OR 'linux:' || m.uid || ':' || m.username = ?)
)`;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
}

function parseInstant(value) {
  const match = typeof value === 'string' && ISO_PATTERN.exec(value);
  if (!match) return NaN;
  const iso = `${match[1]}:${match[2] || '00'}.${match[3] || '000'}Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN;
}

function currentMinute(now) {
  return Math.floor(now / MINUTE) * MINUTE;
}

export function gpuIdsFromMask(mask) {
  const gpus = [];
  for (let gpu = 0; gpu < GPU_COUNT; gpu += 1) {
    if (mask & (1 << gpu)) gpus.push(gpu);
  }
  return gpus;
}

function serialize(row, user, now) {
  const isOwner = row.owner_id === user.id;
  return {
    id: row.id,
    title: row.title,
    start: new Date(row.start_at).toISOString(),
    end: new Date(row.end_at).toISOString(),
    gpus: gpuIdsFromMask(row.gpu_mask),
    memo: row.memo,
    ownerName: row.owner_name,
    isOwner,
    canEdit: isOwner && now < row.end_at,
  };
}

function parseRange(params, now) {
  if (!params.has('start') && !params.has('end')) {
    const jstDay = Math.floor((now + JST_OFFSET) / DAY);
    const daysSinceMonday = (jstDay + 3) % 7;
    return [(jstDay - daysSinceMonday) * DAY - JST_OFFSET, now + 30 * DAY];
  }

  const start = parseInstant(params.get('start'));
  const end = parseInstant(params.get('end'));
  if (!(start < end) || end - start > 366 * DAY) {
    throw new ApiError(400, '取得する期間の開始・終了を366日以内で指定してください。');
  }
  return [start, end];
}

async function readBooking(request) {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiError(415, '予約データをJSON形式で送信してください。');
  }

  let body;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, '予約データを読み取れませんでした。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, '予約データの形式をご確認ください。');
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 80) {
    throw new ApiError(400, '利用目的を1〜80文字で入力してください。');
  }
  if (body.memo !== undefined && (typeof body.memo !== 'string' || body.memo.trim().length > 300)) {
    throw new ApiError(400, 'メモは300文字以内で入力してください。');
  }

  const start = parseInstant(body.start);
  const end = parseInstant(body.end);
  if (!(start < end) || start % MINUTE !== 0 || end % MINUTE !== 0) {
    throw new ApiError(400, '開始・終了時刻を分単位で指定し、終了を開始より後に設定してください。');
  }

  const gpus = body.gpus;
  if (!Array.isArray(gpus) || gpus.length < 1 || gpus.length > GPU_COUNT ||
      new Set(gpus).size !== gpus.length ||
      gpus.some((gpu) => !Number.isInteger(gpu) || gpu < 0 || gpu >= GPU_COUNT)) {
    throw new ApiError(400, '予約するGPUを1〜8基選択してください。');
  }

  const mask = gpus.reduce((selected, gpu) => selected | (1 << gpu), 0);
  return { id: body.id, title, start, end, mask, memo: body.memo?.trim() || '' };
}

async function findOwned(db, id, user) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new ApiError(400, '予約IDをご確認ください。');
  }

  const row = await db.prepare('SELECT * FROM reservations WHERE id = ? AND owner_id = ?')
    .bind(id, user.id).first();
  if (!row) throw new ApiError(404, '変更できる予約が見つかりませんでした。');
  return row;
}

function requireSoonOrLater(start, now) {
  if (start < currentMinute(now)) {
    throw new ApiError(400, '開始時刻は現在以降に設定してください。');
  }
}

function auditReservation(db, user, bookingId, action, now, { title, start, end, mask }) {
  // The audit insert is the next statement in the same D1 transaction as the booking write.
  return db.prepare(`
    INSERT INTO gpu_reservation_audit (booking_id, at, username, tag, action, title, start_at, end_at, gpu_mask)
    SELECT ?, ?, ?, ${USER_DEPARTMENT_TAG}, ?, ?, ?, ?, ? WHERE changes() = 1
  `).bind(bookingId, now, user.name, user.name, user.kind, user.id, action, title, start, end, mask);
}

async function bookingConflictReply(db, booking, error, original) {
  const body = { error };
  const revisionGuard = original ? `
    AND other.id <> ? AND EXISTS (
      SELECT 1 FROM reservations AS edited
      WHERE edited.id = ? AND edited.owner_id = ? AND edited.revision = ?
    )
  ` : '';
  const target = original ? [original.id, original.id, original.owner_id, original.revision] : [];

  try {
    const { results } = await db.prepare(`
      SELECT MAX(other.start_at, ?) AS start_at, MIN(other.end_at, ?) AS end_at,
        (other.gpu_mask & ?) AS gpu_mask
      FROM reservations AS other
      WHERE other.end_at > ? AND other.start_at < ? AND (other.gpu_mask & ?) <> 0
      ${revisionGuard}
      ORDER BY start_at, end_at, gpu_mask
      LIMIT ?
    `).bind(
      booking.start, booking.end, booking.mask,
      booking.start, booking.end, booking.mask,
      ...target, MAX_CONFLICTS + 1,
    ).all();

    if (results.length) {
      body.conflicts = results.slice(0, MAX_CONFLICTS).map((row) => ({
        gpus: gpuIdsFromMask(row.gpu_mask),
        start: new Date(row.start_at).toISOString(),
        end: new Date(row.end_at).toISOString(),
      }));
      if (results.length > MAX_CONFLICTS) body.conflictsTruncated = true;
    }
  } catch {
    // The failed atomic write remains authoritative if current details cannot be read.
  }
  return reply(body, 409);
}

async function createBooking(db, user, booking, now) {
  requireSoonOrLater(booking.start, now);

  const bookingId = crypto.randomUUID();
  // The availability predicate runs inside the write statement, with SQLite's writer lock.
  const mutation = db.prepare(`
    INSERT INTO reservations (id, owner_id, owner_name, title, start_at, end_at, gpu_mask, memo)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM reservations
      WHERE end_at > ? AND start_at < ? AND (gpu_mask & ?) <> 0
    )
    RETURNING *
  `).bind(
    bookingId, user.id, user.name, booking.title,
    booking.start, booking.end, booking.mask, booking.memo,
    booking.start, booking.end, booking.mask,
  );
  const [{ results: [row] }] = await db.batch([
    mutation, auditReservation(db, user, bookingId, 'created', now, booking),
  ]);

  if (!row) return bookingConflictReply(db, booking, '選択したGPUには、この時間帯に重複する予約があります。');
  return reply({ reservation: serialize(row, user, now) }, 201);
}

async function editBooking(db, user, booking) {
  const original = await findOwned(db, booking.id, user);
  const now = Date.now();
  if (original.end_at <= now) throw new ApiError(409, '終了した予約は変更できません。');
  if (booking.end <= now) throw new ApiError(400, '終了時刻は現在より後に設定してください。');

  if (original.start_at <= now) {
    if (booking.start !== original.start_at || booking.mask !== original.gpu_mask) {
      throw new ApiError(400, '利用開始後は開始時刻とGPUを変更できません。');
    }
  } else {
    requireSoonOrLater(booking.start, now);
  }

  const mutation = db.prepare(`
    UPDATE reservations
    SET title = ?, start_at = ?, end_at = ?, gpu_mask = ?, memo = ?,
      owner_name = ?, revision = revision + 1
    WHERE id = ? AND owner_id = ? AND revision = ?
      AND NOT EXISTS (
        SELECT 1 FROM reservations AS other
        WHERE other.id <> ? AND other.end_at > ? AND other.start_at < ?
          AND (other.gpu_mask & ?) <> 0
      )
    RETURNING *
  `).bind(
    booking.title, booking.start, booking.end, booking.mask, booking.memo, user.name,
    original.id, user.id, original.revision, original.id,
    booking.start, booking.end, booking.mask,
  );
  const [{ results: [row] }] = await db.batch([
    mutation, auditReservation(db, user, original.id, 'updated', now, booking),
  ]);

  if (!row) {
    return bookingConflictReply(db, booking, '予約が更新されたか、選択したGPUに重複があります。空き状況をご確認ください。', original);
  }
  return reply({ reservation: serialize(row, user, now) });
}

async function cancelBooking(db, user, id) {
  const original = await findOwned(db, id, user);
  const now = Date.now();
  if (original.end_at <= now) throw new ApiError(409, '終了した予約は取り消せません。');

  // Release the current minute so a teammate can book the GPU immediately.
  const end = currentMinute(now);
  const keepHistory = original.start_at < end;
  const change = keepHistory
    ? db.prepare(`
      UPDATE reservations SET end_at = ?, revision = revision + 1
      WHERE id = ? AND owner_id = ? AND revision = ?
      RETURNING *
    `).bind(end, original.id, user.id, original.revision)
    : db.prepare('DELETE FROM reservations WHERE id = ? AND owner_id = ? AND revision = ?')
      .bind(original.id, user.id, original.revision);

  const released = original.start_at <= now;
  const [result] = await db.batch([
    change,
    auditReservation(db, user, original.id, released ? 'released' : 'canceled', now, {
      title: original.title,
      start: original.start_at,
      end: released ? end : original.end_at,
      mask: original.gpu_mask,
    }),
  ]);
  if (result.meta.changes !== 1) throw new ApiError(409, '予約が更新されました。空き状況をご確認ください。');
  const reservation = keepHistory ? serialize(result.results[0], user, now) : null;
  return reply({ ok: true, reservation });
}

export async function handleGpuApi(request, db, accessSettings) {
  try {
    if (!db) throw new ApiError(503, '予約データベースに接続できません。しばらくしてから再度お試しください。');
    const user = await getGpuUser(request, db, accessSettings);
    if (!user) throw new ApiError(401, '予約を利用するにはログインしてください。');
    const params = new URL(request.url).searchParams;
    if (request.method === 'GET') {
      const now = Date.now();
      const [start, end] = parseRange(params, now);
      const [{ results }, { results: [department] }] = await db.batch([
        db.prepare(`
          SELECT * FROM reservations WHERE end_at > ? AND start_at < ?
          ORDER BY start_at, end_at, id
        `).bind(start, end),
        db.prepare(`SELECT ${USER_DEPARTMENT_TAG} AS tag`).bind(user.name, user.kind, user.id),
      ]);
      return reply({
        user: { name: user.name, kind: user.kind, departmentTag: department.tag },
        reservations: results.map((row) => serialize(row, user, now)),
      });
    }

    if (request.headers.get('Origin') !== new URL(request.url).origin ||
        request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      throw new ApiError(403, '予約ページから操作してください。');
    }
    if (request.method === 'POST') return await createBooking(db, user, await readBooking(request), Date.now());
    if (request.method === 'PATCH') return await editBooking(db, user, await readBooking(request));
    if (request.method === 'DELETE') return await cancelBooking(db, user, params.get('id'));
    return reply({ error: 'この操作には対応していません。' }, 405, { Allow: 'GET, POST, PATCH, DELETE' });
  } catch (error) {
    if (error instanceof ApiError) return reply({ error: error.message }, error.status);
    return reply({ error: '予約データの処理に失敗しました。しばらくしてから再度お試しください。' }, 500);
  }
}
