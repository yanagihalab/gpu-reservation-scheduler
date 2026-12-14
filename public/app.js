import {
  bookingTimes,
  dayMs,
  dayStart,
  floorToMinute,
  freeIntervals,
  fromLocal,
  fullDate,
  hourMs,
  isOverlapping,
  iso,
  localDay,
  localValue,
  minuteMs,
  monthAndDay,
  quarterHourMs,
  reconcileReservation,
  shortDate,
  spanLabel,
  statusAt,
  timeAtHorizontalPoint,
  timeLabel,
  timelineClickBooking,
  timelineDragBooking,
  weekStart,
} from "./reservation-calendar.js";

const select = (id) => document.getElementById(id);
const form = select("booking-form");
const fields = form.elements;
const dialog = select("booking-dialog");
const cancelDialog = select("cancel-dialog");
const scheduleGrid = select("schedule-grid");
const checkboxes = [...form.querySelectorAll('[name="gpus"]')];
const dragThreshold = 5;
const gpuIds = Array.from({ length: 8 }, (_, id) => id);
const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
const endpoint = "/api/reservations";
const state = {
  selected: dayStart(Date.now()),
  view: "week",
  reservations: [],
  currentReservations: [],
  scope: null,
  user: null,
  requestId: 0,
};

let selectedBooking = null;
let busy = false;
let dialogOpener;
let toastTimer;
let timelineDrag;
let calendarRenderPending = false;
let ignoreTimelineClick = false;
let renderedDay;
let availabilityTimer;
let availabilityRequest;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === "button") node.type = "button";
  return node;
}

function period(today, view = state.view) {
  const selected = Math.max(state.selected, today);
  if (view === "day") return { start: selected, end: selected + dayMs };
  const monday = weekStart(selected);
  return { start: Math.max(monday, today), end: monday + 7 * dayMs };
}

function render(now = Date.now()) {
  const today = dayStart(now);
  if (renderedDay !== today) clearTimelineDrag();
  renderedDay = today;
  state.selected = Math.max(state.selected, today);
  const week = period(today, "week");
  const range = state.view === "day" ? period(today) : week;
  const isLoaded = state.scope === weekStart(state.selected);
  const weekly = isLoaded ? state.reservations.filter((booking) => isOverlapping(booking, week)) : [];
  const visible = state.view === "day" ? weekly.filter((booking) => isOverlapping(booking, range)) : weekly;
  const active = state.currentReservations.filter((booking) => statusAt(booking, now) === "予約時間中");
  const available = 8 - new Set(active.flatMap((booking) => booking.gpus)).size;
  select("free-gpus").textContent = state.user ? available : "–";
  select("availability-meter").value = state.user ? available : 0;
  select("weekly-count").textContent = isLoaded ? weekly.length : "–";
  select("new-booking").disabled = !state.user;
  const userLabel = select("user-label");
  userLabel.textContent = state.user?.name ?? "未接続";
  userLabel.title = state.user?.name ?? "";
  select("user-department-tag").textContent = state.user ? state.user.departmentTag ?? "未設定" : "—";
  select("admin-panel-link").hidden = state.user?.kind !== "owner";
  select("member-logout").hidden = state.user?.kind !== "member";
  select("owner-logout").hidden = state.user?.kind !== "owner";
  select("previous-button").disabled = range.start === today;
  const firstDate = fullDate(range.start);
  const lastDay = range.end - dayMs;
  let dateLabel = firstDate;
  if (state.view === "day") {
    dateLabel += "（" + weekdays[localDay(range.start).getUTCDay()] + "）";
  } else if (lastDay > range.start) {
    const sameYear = localDay(range.start).getUTCFullYear() === localDay(lastDay).getUTCFullYear();
    dateLabel += " – " + (sameYear ? monthAndDay(lastDay) : fullDate(lastDay));
  }
  select("week-label").textContent = dateLabel;
  document.querySelectorAll("[data-view]").forEach((button) => {
    const selected = button.dataset.view === state.view;
    button.setAttribute("aria-pressed", String(selected));
    button.classList.toggle("is-selected", selected);
  });
  renderCalendar(range, visible, now, Boolean(state.user) && isLoaded);
  renderReservations(visible, now, isLoaded);
}

function placeOnTimeline(node, start, end, range) {
  const duration = range.end - range.start;
  node.style.setProperty("--left", (start - range.start) / duration * 100 + "%");
  node.style.setProperty("--width", (end - start) / duration * 100 + "%");
}

function beginTimelineDrag(event, track, range, gap, gpu) {
  if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
  clearTimelineDrag();
  timelineDrag = {
    pointerId: event.pointerId,
    opener: event.currentTarget,
    track,
    range,
    gap,
    gpu,
    pressX: event.clientX,
    clientX: event.clientX,
    anchor: timeAtHorizontalPoint(event.clientX, track.getBoundingClientRect(), range),
  };
}

function dragBookingAt(drag, clientX, now) {
  const time = timeAtHorizontalPoint(clientX, drag.track.getBoundingClientRect(), drag.range);
  return timelineDragBooking(drag.anchor, time, drag.gap, now);
}

function updateTimelineSelection(drag) {
  const booking = dragBookingAt(drag, drag.clientX, Date.now());
  drag.preview.hidden = !booking;
  if (!booking) return;
  placeOnTimeline(drag.preview, booking.start, booking.end, drag.range);
  drag.preview.firstChild.textContent = spanLabel(booking.start, booking.end);
}

function moveTimelineDrag(event) {
  const drag = timelineDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (!(event.buttons & 1)) {
    clearTimelineDrag();
    return;
  }

  if (!drag.preview) {
    if (Math.abs(event.clientX - drag.pressX) < dragThreshold) return;
    scheduleGrid.setPointerCapture(drag.pointerId);
    const preview = element("div", "calendar-selection");
    preview.setAttribute("aria-hidden", "true");
    preview.append(element("span"));
    drag.track.append(preview);
    drag.preview = preview;
    scheduleGrid.classList.add("is-selecting");
    ignoreTimelineClick = true;
  }

  event.preventDefault();
  drag.clientX = event.clientX;
  updateTimelineSelection(drag);
}

function clearTimelineDrag() {
  if (!timelineDrag) return;
  timelineDrag.preview?.remove();
  timelineDrag = null;
  scheduleGrid.classList.remove("is-selecting");
  if (calendarRenderPending) {
    // Let the browser dispatch the ordinary click before replacing the pressed button.
    setTimeout(() => { if (!timelineDrag && calendarRenderPending) render(); }, 0);
  }
}

function finishTimelineDrag(event) {
  const drag = timelineDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  const now = Date.now();
  const booking = drag.preview && dragBookingAt(drag, event.clientX, now);
  clearTimelineDrag();
  if (!booking || !state.user || state.scope !== weekStart(state.selected)) return;

  const bookings = state.reservations.filter((record) => record.gpus.includes(drag.gpu) && isOverlapping(record, drag.range));
  const stillAvailable = freeIntervals(bookings, drag.range, now).some(({ start, end }) => start <= booking.start && end >= booking.end);
  if (stillAvailable) openBooking(null, { ...booking, gpu: drag.gpu, opener: drag.opener });
  else notify("空き状況が変わりました。もう一度空き時間を選んでください。");
}

function addFreeSlots(track, intervals, columns, range, gpu, daily) {
  for (const interval of intervals) {
    for (const column of columns) {
      const segment = { start: Math.max(interval.start, column.start), end: Math.min(interval.end, column.end) };
      if (segment.end - segment.start < minuteMs) continue;

      const slot = element("button", "calendar-slot");
      const label = "GPU " + gpu + " · " + spanLabel(segment.start, segment.end) + "の空き枠を予約";
      slot.setAttribute("aria-label", label);
      slot.title = label;
      slot.dataset.focusKey = "slot:" + gpu + ":" + column.start + ":" + segment.end;
      placeOnTimeline(slot, segment.start, segment.end, range);
      const hint = element("span", "", "+ 予約");
      hint.setAttribute("aria-hidden", "true");
      slot.append(hint);
      slot.addEventListener("pointerdown", (event) => beginTimelineDrag(event, track, range, interval, gpu));
      slot.addEventListener("click", (event) => {
        const pointedTime = event.detail
          ? timeAtHorizontalPoint(event.clientX, slot.getBoundingClientRect(), segment)
          : undefined;
        const preferredStart = column.start + (daily ? 0 : 9 * hourMs);
        const booking = timelineClickBooking(segment, interval.end, preferredStart, Date.now(), pointedTime);
        if (booking) openBooking(null, { ...booking, gpu, opener: slot });
        else {
          render();
          notify("この時間帯は終了しました。別の空き枠を選んでください。");
        }
      });
      track.append(slot);
    }
  }
}

function renderCalendar(range, reservations, now, canBook) {
  if (timelineDrag) {
    calendarRenderPending = true;
    return;
  }
  calendarRenderPending = false;
  const grid = scheduleGrid;
  const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  const left = grid.scrollLeft;
  const scrollTop = grid.scrollTop;
  const daily = state.view === "day";
  const today = dayStart(now);
  const duration = range.end - range.start;
  const count = daily ? 8 : duration / dayMs;
  const columnMs = duration / count;
  const columns = Array.from({ length: count }, (_, index) => {
    const start = range.start + index * columnMs;
    const date = localDay(start);
    return {
      start,
      end: start + columnMs,
      isToday: dayStart(start) === today,
      isCurrent: daily ? start <= now && now < start + columnMs : start === today,
      caption: daily ? "" : weekdays[date.getUTCDay()],
      label: daily ? timeLabel(start) : shortDate(start),
    };
  });
  const table = element("div", "calendar-table");
  table.style.setProperty("--columns", count);
  table.dataset.view = state.view;
  const header = element("div", "calendar-row calendar-header");
  const headTrack = element("div", "calendar-head-track");
  for (const column of columns) {
    const heading = element(daily ? "div" : "button", "calendar-day");
    if (!daily) {
      heading.setAttribute("aria-label", fullDate(column.start) + "の日表示を開く");
      heading.dataset.focusKey = "day:" + column.start;
      heading.addEventListener("click", () => {
        state.view = "day";
        changeDate(column.start);
        document.querySelector('[data-view="day"]').focus();
      });
    }
    heading.classList.toggle("is-today", column.isCurrent);
    if (column.caption) heading.append(element("span", "", column.caption));
    heading.append(element("strong", "", column.label));
    headTrack.append(heading);
  }
  header.append(element("div", "gpu-label", "GPU"), headTrack);
  table.append(header);

  for (const gpu of gpuIds) {
    const bookings = reservations.filter(({ gpus }) => gpus.includes(gpu));
    const row = element("div", "calendar-row");
    const label = element("div", "gpu-label");
    label.append(element("span", "gpu-dot"), element("strong", "", "GPU " + gpu));
    const track = element("div", "calendar-track");
    const cells = element("div", "calendar-cells");
    cells.setAttribute("aria-hidden", "true");
    for (const column of columns) {
      const cell = element("div", "calendar-cell");
      cell.classList.toggle("is-today", column.isToday);
      const elapsed = (floorToMinute(now) - column.start) / columnMs;
      cell.style.setProperty("--elapsed", Math.min(1, Math.max(0, elapsed)) * 100 + "%");
      cells.append(cell);
    }
    track.append(cells);
    if (canBook) addFreeSlots(track, freeIntervals(bookings, range, now), columns, range, gpu, daily);
    for (const booking of bookings) {
      const [start, end] = bookingTimes(booking);
      const from = Math.max(start, range.start);
      const to = Math.min(end, range.end);
      const block = element("button", "booking-block");
      block.classList.toggle("is-own", booking.canEdit);
      block.classList.toggle("is-active", statusAt(booking, now) === "予約時間中");
      block.classList.toggle("is-ended", end <= now);
      placeOnTimeline(block, from, to, range);
      block.dataset.focusKey = "booking:" + gpu + ":" + booking.id;
      const labelStart = Math.max(start, today);
      block.title = booking.title + " · " + booking.ownerName + " · " + spanLabel(labelStart, end);
      block.setAttribute("aria-label", block.title);
      block.append(element("strong", "", booking.title), element("span", "", timeLabel(labelStart) + " – " + timeLabel(end)));
      block.addEventListener("click", () => openBooking(booking));
      track.append(block);
    }
    if (range.start <= now && now < range.end) {
      const marker = element("div", "calendar-now");
      marker.style.setProperty("--left", (now - range.start) / duration * 100 + "%");
      marker.setAttribute("aria-hidden", "true");
      track.append(marker);
    }
    row.append(label, track);
    table.append(row);
  }
  grid.replaceChildren(table);
  grid.scrollLeft = left;
  grid.scrollTop = scrollTop;
  if (focused) [...grid.querySelectorAll("[data-focus-key]")].find((node) => node.dataset.focusKey === focused)?.focus({ preventScroll: true });
}

function renderReservations(reservations, now, loaded) {
  const list = select("reservation-list");
  const mine = select("filter").value === "mine";
  const records = mine ? reservations.filter((booking) => booking.isOwner ?? booking.canEdit) : reservations;
  if (!records.length) {
    const note = element("div", "reservation-empty");
    note.append(element("strong", "", loaded ? "表示期間の予約はありません" : "予約データを取得中"));
    if (loaded && !mine) note.append(element("p", "", "カレンダーの空き枠か「新規予約」から予約できます。"));
    list.replaceChildren(note);
    return;
  }
  const table = element("table", "reservation-table");
  const heading = table.createTHead().insertRow();
  for (const label of ["利用目的", "利用時間（JST）", "GPU", "利用者", "状態", "操作"]) {
    const th = element("th", "", label);
    th.scope = "col";
    heading.append(th);
  }
  const body = table.createTBody();
  for (const booking of records) {
    const [start, end] = bookingTimes(booking);
    const row = body.insertRow();
    const name = element("strong", "reservation-name", booking.title);
    const status = statusAt(booking, now);
    const tag = element("span", "reservation-status", status);
    if (status === "予約時間中") tag.classList.add("is-active");
    for (const value of [name, spanLabel(start, end), booking.gpus.map((gpu) => "GPU " + gpu).join(" / "), booking.ownerName, tag]) {
      row.insertCell().append(value);
    }
    const open = element("button", "reservation-action", booking.canEdit ? "編集" : "詳細");
    open.setAttribute("aria-label", booking.title + "の" + open.textContent);
    open.addEventListener("click", () => openBooking(booking));
    row.insertCell().append(open);
  }
  list.replaceChildren(table);
}

async function api(url, options) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "予約データに接続できませんでした。");
    error.status = response.status;
    if (Array.isArray(data.conflicts)) error.conflicts = data.conflicts;
    error.conflictsTruncated = data.conflictsTruncated === true;
    throw error;
  }
  return data;
}

function getWeek(start) {
  return api(endpoint + "?" + new URLSearchParams({ start: iso(start), end: iso(start + 7 * dayMs) }));
}

async function refresh() {
  const now = Date.now();
  const today = dayStart(now);
  if (renderedDay !== today) render(now);
  const id = ++state.requestId;
  const scope = weekStart(state.selected);
  const current = weekStart(now);
  const status = select("refresh-status");
  try {
    const [visible, latest] = await Promise.all([getWeek(scope), scope === current ? null : getWeek(current)]);
    if (id !== state.requestId) return;
    state.scope = scope;
    state.user = visible.user;
    state.reservations = visible.reservations;
    state.currentReservations = (latest || visible).reservations;
    status.textContent = "自動更新 · " + timeLabel(Date.now()) + " JST";
    render();
  } catch (error) {
    if (id !== state.requestId) return;
    if (error.status === 401) {
      state.user = null;
      state.scope = null;
      state.reservations = [];
      state.currentReservations = [];
      const signIn = element("a", "", "ログイン");
      signIn.href = "/";
      status.replaceChildren(signIn);
    } else {
      status.textContent = "予約の取得に失敗しました";
    }
    render();
    if (state.scope === null) {
      select("reservation-list").replaceChildren(element("div", "reservation-empty", error.status === 401
        ? "予約を確認するにはログインしてください。"
        : "予約を取得できませんでした。時間をおいて再試行してください。"));
    }
  }
}

function setError(message = "") {
  const error = select("booking-error");
  error.textContent = message;
  error.hidden = !message;
}

function bookingDraft() {
  return {
    start: fields.start.disabled && selectedBooking ? Date.parse(selectedBooking.start) : fromLocal(fields.start.value),
    end: fromLocal(fields.end.value),
    gpus: checkboxes.filter(({ checked }) => checked).map(({ value }) => Number(value)),
  };
}

function stopAvailabilityCheck() {
  clearTimeout(availabilityTimer);
  availabilityRequest?.abort();
  availabilityRequest = null;
}

function gpuLabel(gpus) {
  return "GPU " + gpus.join("・");
}

function findBookingConflicts(reservations, draft) {
  return reservations.flatMap((booking) => {
    if (!isOverlapping(booking, draft)) return [];
    const gpus = booking.gpus.filter((gpu) => draft.gpus.includes(gpu));
    if (!gpus.length) return [];
    const [start, end] = bookingTimes(booking);
    return [{ gpus, start: iso(Math.max(start, draft.start)), end: iso(Math.min(end, draft.end)) }];
  });
}

function renderBookingConflicts(conflicts, draft, { reservations, range, truncated = false } = {}) {
  const panel = select("booking-conflicts");
  const list = select("booking-conflict-list");
  const actions = select("booking-alternatives");
  const blocked = new Set(conflicts.flatMap(({ gpus }) => gpus));
  for (const checkbox of checkboxes) {
    if (blocked.has(Number(checkbox.value))) {
      checkbox.setAttribute("aria-invalid", "true");
      checkbox.setAttribute("aria-describedby", "booking-conflict-list");
    } else {
      checkbox.removeAttribute("aria-invalid");
      checkbox.removeAttribute("aria-describedby");
    }
  }
  panel.hidden = !conflicts.length;
  const shown = conflicts.slice(0, 24);
  list.replaceChildren(...shown.map(({ gpus, start, end }) =>
    element("li", "", gpuLabel(gpus) + "　" + spanLabel(Date.parse(start), Date.parse(end)) + " JST")));
  if (truncated || shown.length < conflicts.length) list.append(element("li", "", "ほかにも重複する予約があります。"));
  actions.replaceChildren();
  select("booking-conflict-hint").textContent = fields.start.disabled
    ? "予約の終了時刻を調整してください。"
    : "日時またはGPUを変更してください。";
  if (!conflicts.length || !reservations || fields.start.disabled) return;

  const occupied = new Set(reservations.filter((record) => isOverlapping(record, draft)).flatMap(({ gpus }) => gpus));
  const retained = draft.gpus.filter((gpu) => !occupied.has(gpu));
  const available = gpuIds.filter((gpu) => !occupied.has(gpu) && !retained.includes(gpu));
  const replacement = retained.concat(available.slice(0, draft.gpus.length - retained.length));
  if (replacement.length === draft.gpus.length) {
    const sameTime = element("button", "button button-secondary", "同じ時刻に " + gpuLabel(replacement) + " を選ぶ");
    sameTime.addEventListener("click", () => {
      for (const checkbox of checkboxes) checkbox.checked = replacement.includes(Number(checkbox.value));
      checkboxes.find(({ checked }) => checked)?.focus();
      checkBookingAvailability();
    });
    actions.append(sameTime);
  }

  const duration = draft.end - draft.start;
  const selected = reservations.filter(({ gpus }) => gpus.some((gpu) => draft.gpus.includes(gpu)));
  const opening = freeIntervals(selected, range, Date.now()).find(({ start, end }) => end - start >= duration);
  if (opening) {
    const nextTime = element("button", "button button-secondary", "同じGPUで " + spanLabel(opening.start, opening.start + duration) + " に変更");
    nextTime.addEventListener("click", () => {
      fields.start.value = localValue(opening.start);
      fields.end.value = localValue(opening.start + duration);
      fields.start.focus();
      checkBookingAvailability();
    });
    actions.append(nextTime);
  }
}

function checkBookingAvailability(initialConflicts = [], truncated = false) {
  stopAvailabilityCheck();
  const draft = bookingDraft();
  renderBookingConflicts(initialConflicts, draft, { truncated });
  if (!dialog.open || select("booking-submit").hidden || !(draft.start < draft.end) || !draft.gpus.length) return;

  // Stay within the reservation API's maximum query window while looking for a nearby free slot.
  const range = { start: draft.start, end: Math.min(draft.end + dayMs, draft.start + 366 * dayMs) };
  if (range.end < draft.end) return;
  const bookingId = selectedBooking?.id;
  const request = new AbortController();
  availabilityRequest = request;
  availabilityTimer = setTimeout(async () => {
    try {
      const params = new URLSearchParams({ start: iso(range.start), end: iso(range.end) });
      const result = await api(endpoint + "?" + params, { signal: request.signal });
      if (request.signal.aborted) return;
      const reservations = result.reservations.filter(({ id }) => id !== bookingId);
      const conflicts = findBookingConflicts(reservations, draft);
      renderBookingConflicts(conflicts, draft, { reservations, range });
      if (initialConflicts.length && !conflicts.length) {
        notify("最新の空き状況では重複が解消しました。もう一度登録できます。");
      }
    } catch {
      // A temporary read failure should not erase overlap details returned when saving.
    }
  }, initialConflicts.length ? 0 : 200);
}

function openBooking(booking = null, slot = null) {
  if (dialog.open || (!booking && !state.user)) return;
  dialogOpener = slot?.opener ?? document.activeElement;
  selectedBooking = booking;
  form.reset();
  setError();
  const now = Date.now();
  const nextQuarter = Math.ceil(now / quarterHourMs) * quarterHourMs;
  const selectedDay = state.selected === dayStart(now) ? nextQuarter : state.selected + 9 * hourMs;
  const newStart = slot?.start ?? Math.max(selectedDay, nextQuarter);
  const [start, end] = booking ? bookingTimes(booking) : [newStart, slot?.end ?? newStart + hourMs];
  const editable = !booking || (booking.canEdit && end > now);
  const started = booking && start <= now;
  select("booking-title").textContent = !booking ? "新規予約" : editable ? "予約を編集" : "予約の詳細";
  select("booking-hint").textContent = booking
    ? "利用者 " + booking.ownerName + " · " + statusAt(booking, now) + " · 日本標準時（JST）"
    : "利用する GPU と日時を指定してください。日時は日本標準時（JST）です。";
  fields.title.value = booking?.title ?? "";
  fields.memo.value = booking?.memo ?? "";
  fields.start.value = localValue(start);
  fields.end.value = localValue(end);
  fields.start.min = localValue(floorToMinute(now));
  fields.title.readOnly = !editable;
  fields.memo.readOnly = !editable;
  fields.start.disabled = !editable || started;
  fields.end.disabled = !editable;
  for (const checkbox of checkboxes) {
    checkbox.checked = booking ? booking.gpus.includes(Number(checkbox.value)) : Number(checkbox.value) === (slot?.gpu ?? 0);
    checkbox.disabled = !editable || started;
  }
  select("booking-submit").textContent = booking ? "変更を保存" : "予約を登録";
  select("booking-submit").hidden = !editable;
  select("booking-remove").hidden = !booking || !editable;
  select("booking-remove").textContent = started ? "予約枠を解放" : "予約を取り消す";
  select("booking-dismiss").textContent = "閉じる";
  dialog.showModal();
  checkBookingAvailability();
  if (editable) fields.title.focus();
}

function notify(message) {
  const toast = select("snackbar");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}

function afterMutation(message, { id, reservation, start }) {
  const now = Date.now();
  if (state.scope !== null) {
    const visibleWeek = { start: state.scope, end: state.scope + 7 * dayMs };
    state.reservations = reconcileReservation(state.reservations, visibleWeek, id, reservation);
  }
  const currentWeekStart = weekStart(now);
  const currentWeek = { start: currentWeekStart, end: currentWeekStart + 7 * dayMs };
  state.currentReservations = reconcileReservation(state.currentReservations, currentWeek, id, reservation);

  if (cancelDialog.open) cancelDialog.close();
  dialog.close();
  const today = dayStart(now);
  const range = period(today);
  if (start !== undefined && (start < range.start || start >= range.end)) {
    state.selected = Math.max(dayStart(start), today);
  }
  render();
  refresh();
  notify(message);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || (selectedBooking && !selectedBooking.canEdit)) return;
  const draft = bookingDraft();
  const { start, end, gpus } = draft;
  setError();
  if (!fields.title.value.trim()) return setError("予約名を入力してください。");
  if (!gpus.length) return setError("GPU を1基以上選択してください。");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return setError("終了日時は開始日時より後にしてください。");

  const submit = select("booking-submit");
  stopAvailabilityCheck();
  busy = true;
  submit.disabled = true;
  const payload = { title: fields.title.value.trim(), start: iso(start), end: iso(end), gpus, memo: fields.memo.value.trim() };
  if (selectedBooking) payload.id = selectedBooking.id;
  try {
    const { reservation } = await api(endpoint, {
      method: selectedBooking ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    afterMutation(selectedBooking ? "予約を更新しました。" : "予約を登録しました。", {
      id: reservation.id, reservation, start,
    });
  } catch (error) {
    const current = bookingDraft();
    const sameDraft = current.start === start && current.end === end && current.gpus.join(",") === gpus.join(",");
    const conflicts = sameDraft ? error.conflicts ?? [] : [];
    setError(conflicts.length ? "" : error.message);
    if (error.status === 409) {
      if (!sameDraft) setError("送信した予約に競合がありました。現在の入力内容を確認して、もう一度保存してください。");
      checkBookingAvailability(conflicts, error.conflictsTruncated);
      refresh();
    }
  } finally {
    busy = false;
    submit.disabled = false;
  }
});

form.addEventListener("change", (event) => {
  if (["start", "end", "gpus"].includes(event.target.name)) {
    setError();
    if (!busy) checkBookingAvailability();
  }
});

select("booking-remove").addEventListener("click", () => {
  if (busy || !selectedBooking?.canEdit) return;
  const started = Date.parse(selectedBooking.start) <= Date.now();
  const title = select("cancel-title");
  const message = select("cancel-message");
  if (title) title.textContent = started ? "予約枠を解放しますか？" : "予約を取り消しますか？";
  if (message) message.textContent = selectedBooking.title + (started
    ? " の予約終了時刻を現在時刻に変更し、残りの予約枠を解放します。ジョブの終了操作はGPUサーバーの端末で行ってください。"
    : " の予約枠を解放します。");
  select("cancel-confirm").textContent = started ? "予約枠を解放" : "予約を取り消す";
  cancelDialog.showModal();
});
select("cancel-confirm").addEventListener("click", async () => {
  if (busy || !selectedBooking?.canEdit) return;
  const confirm = select("cancel-confirm");
  busy = true;
  confirm.disabled = true;
  const started = Date.parse(selectedBooking.start) <= Date.now();
  setError();
  try {
    const id = selectedBooking.id;
    const { reservation } = await api(endpoint + "?" + new URLSearchParams({ id }), { method: "DELETE" });
    afterMutation(started ? "予約枠を解放しました。" : "予約を取り消しました。", { id, reservation });
  } catch (error) {
    cancelDialog.close();
    setError(error.message);
    refresh();
  } finally {
    busy = false;
    confirm.disabled = false;
  }
});
select("cancel-dismiss").addEventListener("click", () => { if (!busy) cancelDialog.close(); });
for (const id of ["booking-dismiss", "booking-close"]) {
  select(id).addEventListener("click", () => { if (!busy) dialog.close(); });
}
for (const modal of [dialog, cancelDialog]) {
  modal.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
}
dialog.addEventListener("close", () => {
  stopAvailabilityCheck();
  const replacement = dialogOpener?.dataset.focusKey && [...document.querySelectorAll("[data-focus-key]")]
    .find((node) => node.dataset.focusKey === dialogOpener.dataset.focusKey);
  (dialogOpener?.isConnected ? dialogOpener : replacement || select("new-booking")).focus();
});
select("new-booking").addEventListener("click", () => openBooking());
select("member-logout").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.disabled || state.user?.kind !== "member") return;
  button.disabled = true;
  try {
    await api("/api/access/logout", { method: "POST", redirect: "error" });
    window.location.replace("/");
  } catch (error) {
    if (error.status === 401) window.location.replace("/");
    else notify("ログアウトできませんでした。時間をおいて再試行してください。");
  } finally {
    button.disabled = false;
  }
});
select("filter").addEventListener("change", () => render());
select("today-button").addEventListener("click", () => changeDate(dayStart(Date.now())));
select("previous-button").addEventListener("click", () => step(-1));
select("next-button").addEventListener("click", () => step(1));
for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    clearTimelineDrag();
    state.view = button.dataset.view;
    scheduleGrid.scrollLeft = 0;
    render();
  });
}

function step(direction) {
  changeDate(state.selected + direction * (state.view === "day" ? dayMs : 7 * dayMs));
}

function changeDate(date) {
  clearTimelineDrag();
  const now = Date.now();
  const oldWeek = weekStart(state.selected);
  state.selected = Math.max(date, dayStart(now));
  scheduleGrid.scrollLeft = 0;
  render(now);
  if (oldWeek !== weekStart(state.selected) || state.scope === null) refresh();
}

window.addEventListener("pointerdown", () => { ignoreTimelineClick = false; }, true);
scheduleGrid.addEventListener("click", (event) => {
  if (ignoreTimelineClick && event.detail) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
window.addEventListener("pointermove", moveTimelineDrag);
window.addEventListener("pointerup", finishTimelineDrag);
for (const name of ["pointercancel", "lostpointercapture"]) {
  window.addEventListener(name, (event) => {
    if (timelineDrag?.pointerId === event.pointerId) clearTimelineDrag();
  });
}
window.addEventListener("blur", clearTimelineDrag);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && timelineDrag) {
    event.preventDefault();
    clearTimelineDrag();
  }
});
scheduleGrid.addEventListener("scroll", () => {
  if (timelineDrag?.preview) updateTimelineSelection(timelineDrag);
});

function scheduleDayRollover() {
  const now = Date.now();
  setTimeout(() => {
    if (!document.hidden) refresh();
    scheduleDayRollover();
  }, dayStart(now) + dayMs - now);
}

render();
refresh();
scheduleDayRollover();
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
