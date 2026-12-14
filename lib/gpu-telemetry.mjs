import { getGpuUser } from './gpu-access.mjs';
import { prepareGpuUsageWrites, TELEMETRY_STALE_AFTER } from './gpu-usage.mjs';
import { createHash, timingSafeEqual } from 'node:crypto';

const GPU_COUNT = 8;
const BODY_LIMIT = 48 * 1_024;
const MAX_AGE = 120_000;
const FUTURE_TOLERANCE = 10_000;
const MAX_MEMORY_MIB = 1_048_576;
const MAX_PROCESSES = 128;
const ETA_WINDOW = 30 * 24 * 60 * 60 * 1_000;
const GPU_FIELDS = ['index', 'utilizationPct', 'memoryUsedMiB', 'memoryTotalMiB', 'temperatureC'];
const PROCESS_FIELDS = ['pid', 'user', 'gpus', 'eta'];
const ISO_UTC = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}))?Z$/;

class TelemetryError extends Error {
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

function authorizeIngest(headers, key) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TelemetryError(503, 'GPU情報の収集先が設定されていません。');
  }

  const supplied = headers.get('X-GPU-Telemetry-Key');
  if (!supplied || supplied.length > 512) {
    throw new TelemetryError(401, 'GPU情報の送信を認証できませんでした。');
  }

  const suppliedHash = createHash('sha256').update(supplied).digest();
  const keyHash = createHash('sha256').update(key).digest();
  if (!timingSafeEqual(suppliedHash, keyHash)) {
    throw new TelemetryError(401, 'GPU情報の送信を認証できませんでした。');
  }
}

async function readBody(request) {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new TelemetryError(415, 'GPU情報はJSON形式で送信してください。');
  }
  if (Number(request.headers.get('Content-Length')) > BODY_LIMIT) {
    throw new TelemetryError(413, 'GPU情報のサイズが上限を超えています。');
  }
  if (!request.body) throw new TelemetryError(400, 'GPU情報がありません。');

  const buffer = new Uint8Array(BODY_LIMIT);
  const reader = request.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > BODY_LIMIT) {
        await reader.cancel().catch(() => {});
        throw new TelemetryError(413, 'GPU情報のサイズが上限を超えています。');
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } catch (error) {
    if (error instanceof TelemetryError) throw error;
    throw new TelemetryError(400, 'GPU情報のJSONを読み取れませんでした。');
  } finally {
    reader.releaseLock();
  }
}

function exactFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function parseUtcTime(value) {
  const match = typeof value === 'string' && ISO_UTC.exec(value);
  if (!match) return NaN;

  const iso = `${match[1]}.${match[2] || '000'}Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN;
}

function parseSampleTime(value, now) {
  const time = parseUtcTime(value);
  if (!Number.isFinite(time)) {
    throw new TelemetryError(400, '計測時刻はUTCのISO 8601形式で送信してください。');
  }
  if (now - time > MAX_AGE || time - now > FUTURE_TOLERANCE) {
    throw new TelemetryError(400, '計測時刻が現在時刻から離れています。収集側の時計を確認してください。');
  }
  return time;
}

function metricInRange(value, min, max) {
  return value === null || (Number.isFinite(value) && value >= min && value <= max);
}

function memoryInRange(value, min) {
  return value === null || (Number.isInteger(value) && value >= min && value <= MAX_MEMORY_MIB);
}

function validateProcesses(processes, sampledAt) {
  if (processes === undefined || processes === null) return null;
  if (!Array.isArray(processes) || processes.length > MAX_PROCESSES) {
    throw new TelemetryError(400, 'GPUプロセス情報は128件以内で送信してください。');
  }

  const pids = new Set();
  return processes.map((process) => {
    if (!exactFields(process, PROCESS_FIELDS)) {
      throw new TelemetryError(400, 'GPUプロセス情報の項目をご確認ください。');
    }

    const { pid, user, gpus, eta } = process;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pids.has(pid)) {
      throw new TelemetryError(400, 'PIDは重複のない正の整数で送信してください。');
    }
    if (user !== null && (typeof user !== 'string' || /[\p{Cc}\p{Cf}]/u.test(user) ||
        !user.trim() || user.trim().length > 128)) {
      throw new TelemetryError(400, '利用者名は128文字以内で送信してください。');
    }
    if (!Array.isArray(gpus) || gpus.length < 1 || gpus.length > GPU_COUNT ||
        new Set(gpus).size !== gpus.length ||
        gpus.some((gpu) => !Number.isInteger(gpu) || gpu < 0 || gpu >= GPU_COUNT)) {
      throw new TelemetryError(400, 'プロセスのGPU番号は重複しない0〜7で送信してください。');
    }

    const etaTime = eta === null ? null : parseUtcTime(eta);
    if (etaTime !== null && (!Number.isFinite(etaTime) || Math.abs(etaTime - sampledAt) > ETA_WINDOW)) {
      throw new TelemetryError(400, '終了見込みは計測時刻から前後30日以内のUTC時刻で送信してください。');
    }

    pids.add(pid);
    return {
      pid,
      user: user?.trim() ?? null,
      gpus: [...gpus].sort((left, right) => left - right),
      eta: etaTime === null ? null : new Date(etaTime).toISOString(),
    };
  });
}

function validateSample(sample, now) {
  const fields = sample && Object.hasOwn(sample, 'processes')
    ? ['sampledAt', 'gpus', 'processes']
    : ['sampledAt', 'gpus'];
  if (!exactFields(sample, fields) || !Array.isArray(sample.gpus) ||
      sample.gpus.length !== GPU_COUNT) {
    throw new TelemetryError(400, '計測時刻と8基分のGPU情報を送信してください。');
  }

  const sampledAt = parseSampleTime(sample.sampledAt, now);
  const gpus = [];
  for (const gpu of sample.gpus) {
    if (!exactFields(gpu, GPU_FIELDS)) {
      throw new TelemetryError(400, 'GPU情報の項目をご確認ください。');
    }

    const { index, utilizationPct, memoryUsedMiB, memoryTotalMiB, temperatureC } = gpu;
    if (!Number.isInteger(index) || index < 0 || index >= GPU_COUNT || gpus[index]) {
      throw new TelemetryError(400, 'GPU番号は重複しない0〜7で送信してください。');
    }
    if (!metricInRange(utilizationPct, 0, 100) || !memoryInRange(memoryUsedMiB, 0) ||
        !memoryInRange(memoryTotalMiB, 1) || !metricInRange(temperatureC, -50, 150) ||
        (memoryUsedMiB !== null && memoryTotalMiB !== null && memoryUsedMiB > memoryTotalMiB)) {
      throw new TelemetryError(400, 'GPUの使用率、メモリ使用量、温度の値をご確認ください。');
    }

    gpus[index] = { index, utilizationPct, memoryUsedMiB, memoryTotalMiB, temperatureC };
  }
  return { sampledAt, gpus, processes: validateProcesses(sample.processes, sampledAt) };
}

async function getSample(db, request, accessSettings) {
  if (!await getGpuUser(request, db, accessSettings)) {
    throw new TelemetryError(401, 'GPU情報を表示するにはサインインしてください。');
  }

  const row = await db.prepare(`
    SELECT sampled_at, received_at, gpus_json, processes_json FROM gpu_telemetry WHERE slot = 1
  `).first();
  if (!row) return reply({ sample: null, stale: true });

  // A rolled-back Worker can update metrics without updating processes_json.
  const processSample = JSON.parse(row.processes_json);
  const now = Date.now();
  return reply({
    sample: {
      sampledAt: new Date(row.sampled_at).toISOString(),
      gpus: JSON.parse(row.gpus_json),
      processes: processSample?.sampledAt === row.sampled_at ? processSample.processes : null,
    },
    stale: now - row.sampled_at > TELEMETRY_STALE_AFTER || now - row.received_at > TELEMETRY_STALE_AFTER,
  });
}

async function storeSample(db, request, key) {
  authorizeIngest(request.headers, key);
  const body = await readBody(request);
  const receivedAt = Date.now();
  const { sampledAt, gpus, processes } = validateSample(body, receivedAt);
  const processSample = processes === null ? null : JSON.stringify({ sampledAt, processes });

  const writeSample = db.prepare(`
    INSERT INTO gpu_telemetry (slot, sampled_at, received_at, gpus_json, processes_json)
    VALUES (1, ?, ?, ?, ?)
    ON CONFLICT (slot) DO UPDATE SET
      sampled_at = excluded.sampled_at,
      received_at = excluded.received_at,
      gpus_json = excluded.gpus_json,
      processes_json = excluded.processes_json
    WHERE excluded.sampled_at > gpu_telemetry.sampled_at
    RETURNING slot
  `).bind(sampledAt, receivedAt, JSON.stringify(gpus), processSample);

  try {
    const writes = prepareGpuUsageWrites(db, sampledAt, processes);
    const results = await db.batch([...writes, writeSample]);
    return reply({ ok: true, stored: results.at(-1).results.length > 0 });
  } catch {
    // Keep the live feed available if the observation table is not available.
    const stored = await writeSample.first();
    if (stored) console.warn('GPU usage observations were not recorded for a telemetry sample.');
    return reply({ ok: true, stored: stored !== null });
  }
}

export async function handleGpuTelemetry(request, db, ingestKey, accessSettings) {
  try {
    if (!db) throw new TelemetryError(503, 'GPU情報のデータベースに接続できません。');
    if (request.method === 'GET') return await getSample(db, request, accessSettings);
    if (request.method === 'POST') return await storeSample(db, request, ingestKey);
    return reply({ error: 'この操作には対応していません。' }, 405, { Allow: 'GET, POST' });
  } catch (error) {
    if (error instanceof TelemetryError) return reply({ error: error.message }, error.status);
    return reply({ error: 'GPU情報の処理に失敗しました。しばらくしてから再度お試しください。' }, 500);
  }
}
