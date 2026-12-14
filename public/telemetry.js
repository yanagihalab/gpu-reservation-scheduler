const panel = document.getElementById("telemetry-panel");
const grid = document.getElementById("telemetry-grid");
const template = document.getElementById("telemetry-card-template");
const status = document.getElementById("telemetry-status");
const timestamp = document.getElementById("telemetry-time");
const sampleLabel = document.getElementById("telemetry-sample");
const processStatus = document.getElementById("telemetry-process-status");
const processTable = document.getElementById("telemetry-process-table");
const processRows = document.getElementById("telemetry-process-rows");
const activityCount = document.getElementById("live-active-gpus");
const activityUnit = document.getElementById("live-active-unit");
const activityDetail = document.getElementById("live-active-detail");
const refreshInterval = 5_000;
const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const etaFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const memoryFormat = new Intl.NumberFormat("ja-JP", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const numberFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });

const cards = Array.from({ length: 8 }, (_, index) => {
  const card = template.content.cloneNode(true);
  card.querySelector("h3").textContent = "GPU " + index;
  const readings = {
    utilization: card.querySelector('[data-reading="utilization"]'),
    memory: card.querySelector('[data-reading="memory"]'),
    temperature: card.querySelector('[data-reading="temperature"]'),
    bar: card.querySelector(".telemetry-bar span"),
  };
  grid.append(card);
  return readings;
});

let refreshing = false;

function setStatus(state, message) {
  panel.dataset.state = state;
  if (status.textContent !== message) status.textContent = message;
}

function formatGiB(value) {
  return Number.isFinite(value) && value >= 0 ? memoryFormat.format(value / 1024) : "—";
}

function validUtilization(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function renderSample(sample) {
  const observed = sample && new Date(sample.sampledAt);
  if (sample && (!Number.isFinite(observed.valueOf()) || !Array.isArray(sample.gpus))) {
    throw new Error("Invalid telemetry sample");
  }

  const readingsByGpu = new Map(sample?.gpus.map((gpu) => [gpu.index, gpu]));
  for (const [index, card] of cards.entries()) {
    const gpu = readingsByGpu.get(index);
    const utilization = gpu?.utilizationPct;
    const hasUtilization = validUtilization(utilization);
    const temperature = gpu?.temperatureC;
    const used = formatGiB(gpu?.memoryUsedMiB);
    const total = formatGiB(gpu?.memoryTotalMiB);

    card.utilization.textContent = hasUtilization ? numberFormat.format(utilization) + "%" : "—";
    card.bar.style.width = hasUtilization ? utilization + "%" : "0%";
    card.temperature.textContent = Number.isFinite(temperature) ? numberFormat.format(temperature) + " °C" : "—";
    card.memory.textContent = used === "—" && total === "—" ? "—" : used + " / " + total + " GiB";
  }

  sampleLabel.hidden = !observed;
  if (observed) {
    timestamp.dateTime = observed.toISOString();
    timestamp.textContent = dateFormat.format(observed);
  }
  return readingsByGpu;
}

function setActivitySummary(count, unit, detail) {
  activityCount.textContent = count;
  activityUnit.textContent = unit;
  activityUnit.hidden = !unit;
  activityDetail.textContent = detail;
}

function renderActivity(readingsByGpu, processes) {
  const hasProcessData = Array.isArray(processes);
  const gpusWithProcess = new Set(hasProcessData ? processes.flatMap(({ gpus }) => gpus) : []);
  let active = 0;
  let unknown = 0;
  for (const index of cards.keys()) {
    const utilization = readingsByGpu.get(index)?.utilizationPct;
    const measured = validUtilization(utilization);
    if (gpusWithProcess.has(index) || (measured && utilization > 0)) active++;
    // A zero utilization reading can still correspond to a waiting compute process.
    else if (!measured || !hasProcessData) unknown++;
  }

  if (!unknown) setActivitySummary(active, "/ " + cards.length + " 基", "使用率・GPUプロセスから判定");
  else if (unknown === cards.length) setActivitySummary("—", "", "稼働を確認できません");
  else setActivitySummary(active || "—", active ? "基以上" : "", "未確認 " + unknown + " 基");
}

function renderProcesses(processes, unavailableMessage = "プロセス情報を取得できません") {
  const monitored = Array.isArray(processes);
  const hasProcesses = monitored && processes.length > 0;
  processTable.hidden = !hasProcesses;
  processStatus.hidden = hasProcesses;
  if (!hasProcesses) {
    const message = monitored ? "実行中のGPUプロセスはありません" : unavailableMessage;
    if (processStatus.textContent !== message) processStatus.textContent = message;
    processRows.replaceChildren();
    return;
  }

  const rows = document.createDocumentFragment();
  for (const process of processes) {
    const row = document.createElement("tr");
    row.insertCell().textContent = process.gpus.join(", ");
    row.insertCell().textContent = process.user ?? "不明";
    row.insertCell().textContent = process.pid;
    const etaCell = row.insertCell();
    const eta = Date.parse(process.eta);
    if (Number.isFinite(eta)) {
      const time = document.createElement("time");
      time.dateTime = process.eta;
      time.textContent = etaFormat.format(eta);
      etaCell.append(time);
    } else {
      etaCell.className = "telemetry-eta-unavailable";
      etaCell.textContent = "推定に必要な進捗なし";
    }
    rows.append(row);
  }
  processRows.replaceChildren(rows);
}

async function refreshTelemetry() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  try {
    const response = await fetch("/api/telemetry", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(4_500),
    });
    if (!response.ok) throw new Error("Telemetry unavailable");
    const payload = await response.json();
    if (!Object.hasOwn(payload, "sample") || typeof payload.stale !== "boolean") {
      throw new Error("Invalid telemetry response");
    }
    const readingsByGpu = renderSample(payload.sample);
    if (!payload.sample) {
      setStatus("pending", "計測待ち");
      renderProcesses(null, "プロセス計測待ち");
      setActivitySummary("—", "", "計測待ち");
    } else if (payload.stale) {
      setStatus("stale", "計測の更新停止");
      renderProcesses(null, "プロセス計測の更新停止");
      setActivitySummary("—", "", "計測の更新停止");
    } else {
      setStatus("live", "計測データ受信中");
      renderProcesses(payload.sample.processes);
      renderActivity(readingsByGpu, payload.sample.processes);
    }
  } catch {
    setStatus("offline", "接続を確認できません");
    renderProcesses(null, "プロセス情報に接続できません");
    setActivitySummary("—", "", "計測に接続できません");
  } finally {
    refreshing = false;
  }
}

document.addEventListener("visibilitychange", refreshTelemetry);
window.setInterval(refreshTelemetry, refreshInterval);
void refreshTelemetry();
