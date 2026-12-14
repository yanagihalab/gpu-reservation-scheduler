const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CHECKPOINT_INTERVAL = MINUTE;
const OBSERVATION_GAP = 3 * MINUTE;
const PAGE_SIZE = 100;
export const TELEMETRY_STALE_AFTER = 30_000;

export class GpuUsageQueryError extends Error {}

// Only the latest sample can advance usage history. The telemetry write
// follows these statements in the same transaction.
const isNewSample = `NOT EXISTS (
  SELECT 1 FROM gpu_telemetry WHERE slot = 1 AND sampled_at >= ?
)`;
const incomingPairs = `
  SELECT json_extract(value, '$[0]') AS username, json_extract(value, '$[1]') AS gpu
  FROM json_each(?)
`;
const processPairs = `
  SELECT DISTINCT t.sampled_at, COALESCE(json_extract(p.value, '$.user'), '') AS username, g.value AS gpu
  FROM telemetry_sample AS t
  CROSS JOIN json_each(t.processes_json, '$.processes') AS p
  CROSS JOIN json_each(p.value, '$.gpus') AS g
`;

function observedPairs(processes) {
  const pairs = new Map();
  for (const { user, gpus } of processes ?? []) {
    // An empty stored username represents a process whose owner is unknown.
    const username = user ?? '';
    for (const gpu of gpus) {
      const pair = [username, gpu];
      pairs.set(JSON.stringify(pair), pair);
    }
  }
  return JSON.stringify([...pairs.values()]);
}

export function prepareGpuUsageWrites(db, sampledAt, processes) {
  const incoming = observedPairs(processes);
  const gapStart = sampledAt - OBSERVATION_GAP;
  const checkpoint = db.prepare(`
    WITH telemetry_sample AS (
      SELECT sampled_at, processes_json FROM gpu_telemetry
      WHERE slot = 1 AND json_extract(processes_json, '$.sampledAt') = sampled_at
    ), previous_pairs AS (${processPairs})
    UPDATE gpu_usage_observations AS usage
    SET last_seen_at = previous_pairs.sampled_at
    FROM previous_pairs
    WHERE usage.is_open = 1
      AND usage.username = previous_pairs.username AND usage.gpu = previous_pairs.gpu
      AND usage.last_seen_at < previous_pairs.sampled_at
      AND ${isNewSample}
      AND ((usage.username, usage.gpu) NOT IN (${incomingPairs}) OR previous_pairs.sampled_at < ?)
  `).bind(sampledAt, incoming, gapStart);

  // Unavailable process data does not establish that any observation ended.
  if (processes === null) return [checkpoint];

  const close = db.prepare(`
    WITH incoming AS (${incomingPairs})
    UPDATE gpu_usage_observations
    SET is_open = 0
    WHERE is_open = 1 AND ${isNewSample}
      AND (
        ((username, gpu) NOT IN (SELECT username, gpu FROM incoming)
          AND (username = '' OR gpu NOT IN (SELECT gpu FROM incoming WHERE username = '')))
        OR (last_seen_at < ? AND (username, gpu) IN (SELECT username, gpu FROM incoming))
      )
  `).bind(incoming, sampledAt, gapStart);
  const observe = db.prepare(`
    WITH incoming AS (${incomingPairs})
    INSERT INTO gpu_usage_observations (username, gpu, first_seen_at, last_seen_at)
    SELECT username, gpu, ?, ? FROM incoming WHERE ${isNewSample}
    ON CONFLICT (username, gpu) WHERE is_open = 1 DO UPDATE SET last_seen_at = excluded.last_seen_at
      WHERE excluded.last_seen_at - gpu_usage_observations.last_seen_at >= ?
  `).bind(incoming, sampledAt, sampledAt, sampledAt, CHECKPOINT_INTERVAL);
  return [checkpoint, close, observe];
}

function readCursor(before) {
  if (before === null) return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  if (/^\d{1,16}\.\d{1,16}$/.test(before)) {
    const cursor = before.split('.').map(Number);
    if (cursor.every((value) => Number.isSafeInteger(value) && value > 0)) return cursor;
  }
  throw new GpuUsageQueryError('使用履歴のページ指定が正しくありません。');
}

export async function listGpuUsage(db, params) {
  const days = params.get('days') ?? '7';
  if (!['7', '30', '90', 'all'].includes(days)) {
    throw new GpuUsageQueryError('使用履歴の期間は7日、30日、90日、またはすべてから選択してください。');
  }
  const [beforeTime, beforeId] = readCursor(params.get('before'));
  const now = Date.now();
  const since = days === 'all' ? 0 : now - Number(days) * DAY;
  const freshSince = now - TELEMETRY_STALE_AFTER;
  const { results } = await db.prepare(`
    WITH page AS (
      SELECT id, username, gpu, first_seen_at, last_seen_at, is_open FROM gpu_usage_observations
      WHERE last_seen_at >= ? AND (last_seen_at, id) < (?, ?)
      ORDER BY last_seen_at DESC, id DESC LIMIT ?
    ), telemetry_sample AS (
      SELECT sampled_at, processes_json, (sampled_at >= ? AND received_at >= ?) AS fresh
      FROM gpu_telemetry
      WHERE slot = 1 AND json_extract(processes_json, '$.sampledAt') = sampled_at
    ), current_pairs AS (${processPairs})
    SELECT page.*, tag.tag, CASE
      WHEN page.is_open = 1 AND (page.username, page.gpu) IN (SELECT username, gpu FROM current_pairs)
      THEN (SELECT sampled_at FROM telemetry_sample)
    END AS observed_at, COALESCE((SELECT fresh FROM telemetry_sample), 0) AS fresh
    FROM page
    LEFT JOIN gpu_access_members AS m ON m.username = page.username
    LEFT JOIN gpu_member_tags AS tag ON tag.uid = m.uid AND tag.username = m.username
    ORDER BY page.last_seen_at DESC, page.id DESC
  `).bind(since, beforeTime, beforeId, PAGE_SIZE + 1, freshSince, freshSince).all();

  const page = results.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    entries: page.map((row) => ({
      username: row.username || null,
      tag: row.tag,
      gpu: row.gpu,
      firstSeenAt: new Date(row.first_seen_at).toISOString(),
      lastSeenAt: new Date(row.observed_at ?? row.last_seen_at).toISOString(),
      active: row.is_open ? (row.observed_at !== null && row.fresh === 1 ? true : null) : false,
    })),
    nextCursor: results.length > PAGE_SIZE ? `${last.last_seen_at}.${last.id}` : null,
  };
}
