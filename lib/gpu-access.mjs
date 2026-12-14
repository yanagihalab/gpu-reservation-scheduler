import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = '__Host-h100-access';
const COOKIE_ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const MEMBERSHIP_TTL = 5 * 60 * 1_000;
const CODE_TTL = 5 * 60 * 1_000;
const SESSION_TTL = 8 * 60 * 60 * 1_000;
const MAX_MEMBERS = 4_096;
const MAX_MEMBERSHIP_BODY = 512 * 1_024;
const MAX_SMALL_BODY = 2_048;
const USERNAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.@-]{0,126}\$?$/u;
const CODE_TOKEN = /^[A-Za-z0-9_-]{27}$/;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const CURRENT_MEMBER_JOIN = `
  JOIN gpu_access_members AS m ON m.uid = c.uid AND m.username = c.username
  JOIN gpu_access_inventory AS i ON i.slot = 1
`;

class GpuAccessError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

function tokenHash(kind, token) {
  return sha256(`${kind}:${token}`).toString('hex');
}

function authorizeBroker(headers, key) {
  if (typeof key !== 'string' || !key) {
    throw new GpuAccessError(503, 'GPUサーバーの認証設定が完了していません。');
  }
  const supplied = headers.get('X-GPU-Access-Key');
  if (!supplied || supplied.length > 512 || !timingSafeEqual(sha256(supplied), sha256(key))) {
    throw new GpuAccessError(401, 'GPUサーバーからの認証を確認できませんでした。');
  }
}

function requireSameOrigin(request) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    throw new GpuAccessError(403, 'このサイトのログイン画面から操作してください。');
  }
}

function exactFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

async function readJson(request, limit) {
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (type !== 'application/json') throw new GpuAccessError(415, 'データはJSON形式で送信してください。');
  if (Number(request.headers.get('Content-Length')) > limit) {
    throw new GpuAccessError(413, '送信データのサイズが上限を超えています。');
  }
  if (!request.body) throw new GpuAccessError(400, '送信データがありません。');

  const buffer = new Uint8Array(limit);
  const reader = request.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > limit) {
        await reader.cancel().catch(() => {});
        throw new GpuAccessError(413, '送信データのサイズが上限を超えています。');
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } catch (error) {
    if (error instanceof GpuAccessError) throw error;
    throw new GpuAccessError(400, '送信データのJSONを読み取れませんでした。');
  } finally {
    reader.releaseLock();
  }
}

function readMember(value) {
  if (!exactFields(value, ['uid', 'username']) || !Number.isInteger(value.uid) ||
      value.uid < 1 || value.uid > 4_294_967_294 || typeof value.username !== 'string' ||
      !USERNAME.test(value.username)) {
    throw new GpuAccessError(400, 'GPUサーバーのUIDとアカウント名をご確認ください。');
  }
  return { uid: value.uid, username: value.username };
}

function getSessionToken(headers) {
  const prefix = `${COOKIE_NAME}=`;
  const field = headers.get('Cookie')?.split(';').map((item) => item.trim())
    .find((item) => item.startsWith(prefix));
  const value = field?.slice(prefix.length);
  return value && SESSION_TOKEN.test(value) ? value : null;
}

export function adminGatewayConfigured({ trustGateway, ownerEmail, ownerUsername } = {}) {
  return trustGateway === true && Boolean(ownerEmail?.trim() && ownerUsername?.trim());
}

async function getGatewayOwner(headers, db, settings, membershipCutoff) {
  if (!adminGatewayConfigured(settings)) return null;

  const trustedId = headers.get('X-GPU-Authenticated-Id');
  const trustedEmail = headers.get('X-GPU-Authenticated-Email');
  if (!trustedId || trustedEmail?.toLowerCase() !== settings.ownerEmail.trim().toLowerCase()) {
    return null;
  }

  const owner = await db.prepare(`
    SELECT m.username FROM gpu_access_members AS m
    JOIN gpu_access_inventory AS i ON i.slot = 1
    WHERE m.username = ? AND i.synced_at > ?
  `).bind(settings.ownerUsername.trim(), membershipCutoff).first();
  return owner ? { id: trustedId, name: owner.username, kind: 'owner' } : null;
}

async function getSessionMember(headers, db, now, membershipCutoff) {
  const token = getSessionToken(headers);
  if (!token) return null;
  const member = await db.prepare(`
    SELECT c.uid, c.username FROM gpu_access_credentials AS c
    ${CURRENT_MEMBER_JOIN}
    WHERE c.token_hash = ? AND c.kind = 'session' AND c.expires_at > ? AND i.synced_at > ?
  `).bind(tokenHash('session', token), now, membershipCutoff).first();
  if (!member) return null;

  return { id: `linux:${member.uid}:${member.username}`, name: member.username, kind: 'member' };
}

export async function getGpuUser(request, db, settings = {}) {
  if (!db) return null;

  const now = Date.now();
  const membershipCutoff = now - MEMBERSHIP_TTL;
  const owner = await getGatewayOwner(request.headers, db, settings, membershipCutoff);
  return owner ?? getSessionMember(request.headers, db, now, membershipCutoff);
}

async function syncMembership(request, db) {
  const body = await readJson(request, MAX_MEMBERSHIP_BODY);
  if (!exactFields(body, ['members']) || !Array.isArray(body.members) || body.members.length > MAX_MEMBERS) {
    throw new GpuAccessError(400, 'GPUサーバーのアカウント一覧をご確認ください。');
  }

  const members = body.members.map(readMember);
  if (new Set(members.map(({ uid }) => uid)).size !== members.length ||
      new Set(members.map(({ username }) => username)).size !== members.length) {
    throw new GpuAccessError(400, 'GPUサーバーのUIDまたはアカウント名が重複しています。');
  }

  const rows = JSON.stringify(members);
  const incomingMembers = `
    SELECT json_extract(value, '$.uid'), json_extract(value, '$.username') FROM json_each(?)
  `;
  const now = Date.now();
  await db.batch([
    db.prepare(`
      DELETE FROM gpu_access_members WHERE (uid, username) NOT IN (${incomingMembers})
    `).bind(rows),
    db.prepare(`
      INSERT OR IGNORE INTO gpu_access_members (uid, username) ${incomingMembers}
    `).bind(rows),
    db.prepare(`
      INSERT INTO gpu_access_inventory (slot, synced_at) VALUES (1, ?)
      ON CONFLICT (slot) DO UPDATE SET synced_at = excluded.synced_at
    `).bind(now),
    db.prepare(`
      DELETE FROM gpu_access_credentials AS c WHERE c.expires_at <= ? OR NOT EXISTS (
        SELECT 1 FROM gpu_access_members AS m WHERE m.uid = c.uid AND m.username = c.username
      )
    `).bind(now),
  ]);
  return reply({ ok: true });
}

async function issueCode(request, db) {
  const { uid, username } = readMember(await readJson(request, MAX_SMALL_BODY));
  const now = Date.now();
  const code = randomBytes(20).toString('base64url');
  const saved = await db.prepare(`
    INSERT INTO gpu_access_credentials (token_hash, kind, uid, username, expires_at)
    SELECT ?, 'code', m.uid, m.username, ? FROM gpu_access_members AS m
    JOIN gpu_access_inventory AS i ON i.slot = 1
    WHERE m.uid = ? AND m.username = ? AND i.synced_at > ?
    RETURNING kind
  `).bind(tokenHash('code', code), now + CODE_TTL, uid, username, now - MEMBERSHIP_TTL).first();
  if (!saved) throw new GpuAccessError(403, 'このGPUサーバーアカウントの現在の登録を確認できません。');
  return reply({ code });
}

async function redeemCode(request, db) {
  const body = await readJson(request, MAX_SMALL_BODY);
  if (!exactFields(body, ['code']) || typeof body.code !== 'string' || !CODE_TOKEN.test(body.code)) {
    throw new GpuAccessError(400, 'GPUサーバーで発行したログインコードを入力してください。');
  }

  const now = Date.now();
  const session = randomBytes(32).toString('base64url');
  const codeHash = tokenHash('code', body.code);
  const [inserted] = await db.batch([
    db.prepare(`
      INSERT INTO gpu_access_credentials (token_hash, kind, uid, username, expires_at)
      SELECT ?, 'session', c.uid, c.username, ? FROM gpu_access_credentials AS c
      ${CURRENT_MEMBER_JOIN}
      WHERE c.token_hash = ? AND c.kind = 'code' AND c.expires_at > ? AND i.synced_at > ?
    `).bind(tokenHash('session', session), now + SESSION_TTL, codeHash, now, now - MEMBERSHIP_TTL),
    db.prepare('DELETE FROM gpu_access_credentials WHERE token_hash = ? AND kind = \'code\'').bind(codeHash),
  ]);

  if (inserted.meta.changes !== 1) {
    throw new GpuAccessError(401, 'ログインコードの有効期限をご確認のうえ、GPUサーバーで再発行してください。');
  }
  return reply({ ok: true }, 200, {
    'Set-Cookie': `${COOKIE_NAME}=${session}; ${COOKIE_ATTRIBUTES}; Max-Age=${SESSION_TTL / 1_000}`,
  });
}

async function logout(request, db) {
  const token = getSessionToken(request.headers);
  if (token) {
    await db.prepare("DELETE FROM gpu_access_credentials WHERE token_hash = ? AND kind = 'session'")
      .bind(tokenHash('session', token)).run();
  }
  return reply({ ok: true }, 200, { 'Set-Cookie': `${COOKIE_NAME}=; ${COOKIE_ATTRIBUTES}; Max-Age=0` });
}

export async function handleGpuAccess(request, db, { brokerKey } = {}) {
  try {
    if (request.method !== 'POST') {
      return reply({ error: 'この操作には対応していません。' }, 405, { Allow: 'POST' });
    }
    if (!db) throw new GpuAccessError(503, 'ログイン用のデータベースに接続できません。');

    const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1);
    if (action === 'sync' || action === 'issue') {
      authorizeBroker(request.headers, brokerKey);
      return action === 'sync' ? await syncMembership(request, db) : await issueCode(request, db);
    }
    if (action === 'redeem' || action === 'logout') {
      requireSameOrigin(request);
      return action === 'redeem' ? await redeemCode(request, db) : await logout(request, db);
    }
    return reply({ error: '指定された操作が見つかりません。' }, 404);
  } catch (error) {
    if (error instanceof GpuAccessError) return reply({ error: error.message }, error.status);
    return reply({ error: 'ログイン処理に失敗しました。しばらくしてからお試しください。' }, 500);
  }
}
