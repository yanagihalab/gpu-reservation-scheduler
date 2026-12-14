const byId = (id) => document.getElementById(id);
const memberPath = "/api/admin/members";
const memberPageSize = 20;
const members = {
  search: byId("members-search"),
  refresh: byId("members-refresh"),
  table: byId("members-table"),
  rows: byId("members-rows"),
  message: byId("members-message"),
  pagination: byId("members-pagination"),
  count: byId("members-count"),
  previous: byId("members-previous"),
  next: byId("members-next"),
  entries: [],
  drafts: new Map(),
  saves: new Map(),
  feedback: new Map(),
  editors: new Map(),
  page: 0,
  loaded: false,
  error: "",
  controller: null,
};
let accessLost = false;

const localTime = {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
};
const minutes = new Intl.DateTimeFormat("ja-JP", localTime);
const seconds = new Intl.DateTimeFormat("ja-JP", { ...localTime, second: "2-digit" });
const actions = { created: "作成", updated: "変更", canceled: "取り消し", released: "早期終了" };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function message(node, text = "", state = "") {
  node.textContent = text;
  node.dataset.state = state;
  node.hidden = !text;
}

async function request(url, { signal, method = "GET", body }) {
  const options = {
    method,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  };
  if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("通信に失敗しました。時間をおいて再試行してください。");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(typeof data?.error === "string" ? data.error : "");
    error.status = response.status;
    throw error;
  }
  if (!data || typeof data !== "object") throw new Error("データを読み取れませんでした。");
  return data;
}

function handleAccessFailure(error) {
  if (error.status !== 401 && error.status !== 403) return false;
  if (accessLost) return true;
  accessLost = true;
  members.controller?.abort();
  for (const controller of members.saves.values()) controller.abort();
  members.entries = [];
  members.drafts.clear();
  members.saves.clear();
  members.feedback.clear();
  members.editors.clear();
  members.search.value = "";
  members.rows.replaceChildren();
  for (const log of logs) {
    log.controller?.abort();
    log.rows.replaceChildren();
  }
  byId("admin-content").hidden = true;
  byId("admin-access-message").textContent = error.status === 403
    ? "この画面の表示には管理者権限が必要です。"
    : "ログインの有効期限が切れました。管理者として再度ログインしてください。";
  const access = byId("admin-access");
  access.hidden = false;
  access.focus();
  return true;
}

function validMember(entry) {
  return typeof entry?.username === "string" && (entry.tag === null || typeof entry.tag === "string");
}

function syncMemberControls() {
  members.search.disabled = !members.loaded || Boolean(members.controller);
  members.refresh.disabled = Boolean(members.controller) || members.saves.size > 0;
}

function editorValue(entry) {
  return members.drafts.get(entry.username) ?? entry.tag ?? "";
}

function syncEditor(entry) {
  const editor = members.editors.get(entry.username);
  if (!editor) return;
  const saving = members.saves.has(entry.username);
  const value = editorValue(entry);
  if (editor.input.value !== value) editor.input.value = value;
  editor.input.readOnly = saving;
  editor.save.disabled = saving || (value.trim() || null) === entry.tag;
  const feedback = members.feedback.get(entry.username);
  message(editor.feedback, saving ? "保存中…" : feedback?.text, feedback?.state);
}

function memberRow(entry) {
  const { username } = entry;
  const row = element("tr");
  row.insertCell().textContent = username;
  const cell = row.insertCell();
  const form = element("form", "admin-tag-form");
  const input = element("input", "admin-tag-input");
  input.type = "text";
  input.maxLength = 60;
  input.placeholder = "未設定";
  input.dataset.member = username;
  input.dataset.field = "input";
  input.setAttribute("aria-label", username + " のタグ");
  const save = element("button", "button button-quiet", "保存");
  save.type = "submit";
  save.dataset.member = username;
  save.dataset.field = "save";
  save.setAttribute("aria-label", username + " のタグを保存");
  const feedback = element("p", "admin-tag-feedback");
  feedback.setAttribute("role", "status");
  form.append(input, save, feedback);
  cell.append(form);

  members.editors.set(username, { input, save, feedback });
  syncEditor(entry);
  input.addEventListener("input", () => {
    members.drafts.set(username, input.value);
    members.feedback.delete(username);
    syncEditor(entry);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveTag(entry);
  });
  return row;
}

function searchKey(value) {
  return value.trim().normalize("NFKC").toLowerCase();
}

function renderMembers() {
  const query = searchKey(members.search.value);
  const filtered = members.entries.filter(({ username, tag }) => searchKey(username + " " + (tag ?? "")).includes(query));
  const pageCount = Math.ceil(filtered.length / memberPageSize);
  members.page = Math.max(0, Math.min(members.page, pageCount - 1));
  const start = members.page * memberPageSize;
  const visible = filtered.slice(start, start + memberPageSize);
  const focused = document.activeElement?.dataset;
  const rows = document.createDocumentFragment();
  members.editors.clear();
  for (const entry of visible) rows.append(memberRow(entry));
  members.rows.replaceChildren(rows);

  members.table.hidden = !visible.length;
  members.pagination.hidden = !visible.length;
  members.previous.disabled = members.page === 0;
  members.next.disabled = members.page + 1 >= pageCount;
  members.count.textContent = visible.length ? (start + 1) + "–" + (start + visible.length) + " / " + filtered.length + " 人" : "";
  const empty = members.loaded && !visible.length
    ? (query ? "条件に一致する利用者はいません。" : "同期済みの利用者がいません。")
    : "";
  message(members.message, members.error || empty, members.error ? "error" : "");
  if (focused?.member && (focused.field === "input" || focused.field === "save")) {
    const editor = members.editors.get(focused.member);
    const target = editor?.[focused.field];
    (target && !target.disabled ? target : editor?.input || members.search).focus({ preventScroll: true });
  }
}

async function loadMembers() {
  if (accessLost || members.saves.size) return;
  members.controller?.abort();
  const controller = new AbortController();
  members.controller = controller;
  members.table.hidden = true;
  members.pagination.hidden = true;
  syncMemberControls();
  message(members.message, "利用者を読み込み中…");
  try {
    const data = await request(memberPath, { signal: controller.signal });
    if (accessLost || controller.signal.aborted) return;
    if (!Array.isArray(data.members) || !data.members.every(validMember)) throw new Error("利用者情報を読み取れませんでした。");
    members.entries = data.members;
    members.loaded = true;
    members.error = "";
  } catch (error) {
    if (accessLost || controller.signal.aborted || handleAccessFailure(error)) return;
    members.error = error.message || "利用者の読み込みに失敗しました。";
  } finally {
    if (!accessLost && members.controller === controller) {
      members.controller = null;
      syncMemberControls();
      renderMembers();
    }
  }
}

async function saveTag(entry) {
  const { username } = entry;
  const tag = editorValue(entry).trim() || null;
  if (accessLost || members.controller || members.saves.has(username) || tag === entry.tag) return;
  const controller = new AbortController();
  members.saves.set(username, controller);
  members.feedback.delete(username);
  syncMemberControls();
  syncEditor(entry);
  let saved = false;
  try {
    const { member } = await request(memberPath, { signal: controller.signal, method: "PUT", body: { username, tag } });
    if (accessLost || controller.signal.aborted) return;
    if (!validMember(member) || member.username !== username) throw new Error("保存結果を読み取れませんでした。");
    entry.tag = member.tag;
    members.drafts.delete(username);
    members.feedback.set(username, { text: member.tag === null ? "タグを解除しました。" : "保存しました。", state: "success" });
    saved = true;
  } catch (error) {
    if (accessLost || controller.signal.aborted || handleAccessFailure(error)) return;
    members.feedback.set(username, { text: error.message || "タグを保存できませんでした。入力を残しています。", state: "error" });
  } finally {
    members.saves.delete(username);
    if (!accessLost) {
      syncMemberControls();
      if (saved && members.search.value.trim()) renderMembers();
      else syncEditor(entry);
    }
  }
}

function timeElement(value, formatter) {
  const instant = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(instant)) return element("span", "admin-empty-tag", "—");
  const time = element("time", "admin-time", formatter.format(instant));
  time.dateTime = value;
  return time;
}

function tagElement(tag) {
  return tag ?? element("span", "admin-empty-tag", "—");
}

function stateElement(text, modifier = "") {
  const state = element("span", "admin-log-state", text);
  if (modifier) state.classList.add(modifier);
  return state;
}

function usageCells(entry) {
  return [
    entry.username ?? "不明",
    tagElement(entry.tag),
    "GPU " + entry.gpu,
    timeElement(entry.firstSeenAt, seconds),
    timeElement(entry.lastSeenAt, seconds),
    entry.active ? stateElement("観測中", "is-active") : stateElement("過去の観測"),
  ];
}

function reservationCells(entry) {
  const range = element("div", "admin-time-range");
  const endTime = element("span", "admin-time-end");
  endTime.append("〜 ", timeElement(entry.end, minutes));
  range.append(timeElement(entry.start, minutes), endTime);
  const action = Object.hasOwn(actions, entry.action) ? actions[entry.action] : "不明";
  return [
    timeElement(entry.at, seconds),
    entry.username ?? "不明",
    tagElement(entry.tag),
    stateElement(action, entry.action === "canceled" ? "is-canceled" : ""),
    entry.title,
    range,
    entry.gpus.map((gpu) => "GPU " + gpu).join("、"),
  ];
}

function logView(name, label, cells) {
  return {
    name, label, cells,
    days: byId(name + "-days"),
    refresh: byId(name + "-refresh"),
    more: byId(name + "-more"),
    pagination: byId(name + "-pagination"),
    table: byId(name + "-table"),
    rows: byId(name + "-rows"),
    message: byId(name + "-message"),
    count: byId(name + "-count"),
    cursor: null,
    total: 0,
    controller: null,
  };
}

const logs = [
  logView("usage", "GPU利用ログ", usageCells),
  logView("reservations", "予約の操作履歴", reservationCells),
];

function updateLogControls(log) {
  log.table.hidden = !log.total;
  log.pagination.hidden = !log.total;
  log.more.hidden = !log.cursor;
  log.more.disabled = Boolean(log.controller);
  log.refresh.disabled = Boolean(log.controller);
  log.count.textContent = "表示中 " + log.total + " 件";
}

async function loadLog(log, append = false) {
  if (accessLost || (append && (log.controller || !log.cursor))) return;
  const cursor = append ? log.cursor : null;
  log.controller?.abort();
  const controller = new AbortController();
  log.controller = controller;
  if (!append) {
    log.rows.replaceChildren();
    log.total = 0;
    log.cursor = null;
  }
  const query = new URLSearchParams({ days: log.days.value });
  if (cursor) query.set("before", cursor);
  updateLogControls(log);
  message(log.message, log.label + "を読み込み中…");
  try {
    const { entries, nextCursor } = await request("/api/admin/" + log.name + "?" + query, { signal: controller.signal });
    if (accessLost || controller.signal.aborted) return;
    if (!Array.isArray(entries) || (nextCursor !== null && (typeof nextCursor !== "string" || !nextCursor || nextCursor === cursor))) {
      throw new Error("履歴を読み取れませんでした。");
    }
    const rows = document.createDocumentFragment();
    for (const entry of entries) {
      const row = element("tr");
      for (const value of log.cells(entry)) row.insertCell().append(value);
      rows.append(row);
    }
    log.rows.append(rows);
    log.total += entries.length;
    log.cursor = nextCursor;
    message(log.message, log.total ? "" : "表示期間に記録された" + log.label + "はありません。");
    if (!log.cursor && log.more === document.activeElement) log.table.focus({ preventScroll: true });
  } catch (error) {
    if (accessLost || controller.signal.aborted || handleAccessFailure(error)) return;
    message(log.message, error.message || log.label + "の読み込みに失敗しました。", "error");
  } finally {
    if (!accessLost && log.controller === controller) {
      log.controller = null;
      updateLogControls(log);
    }
  }
}

members.search.addEventListener("input", () => {
  members.page = 0;
  renderMembers();
});
members.refresh.addEventListener("click", () => { void loadMembers(); });
members.previous.addEventListener("click", () => { members.page--; renderMembers(); });
members.next.addEventListener("click", () => { members.page++; renderMembers(); });
for (const log of logs) {
  log.days.addEventListener("change", () => { void loadLog(log); });
  log.refresh.addEventListener("click", () => { void loadLog(log); });
  log.more.addEventListener("click", () => { void loadLog(log, true); });
  void loadLog(log);
}
void loadMembers();
