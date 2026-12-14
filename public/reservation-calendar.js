/* Calendar calculations use UTC epoch milliseconds and a fixed JST offset. */

export const dayMs = 86_400_000;
const jstOffset = 32_400_000;
export const minuteMs = 60_000;
export const quarterHourMs = 15 * minuteMs;
export const hourMs = 60 * minuteMs;

export function floorToMinute(time) {
  return Math.floor(time / minuteMs) * minuteMs;
}

export function iso(time) {
  return new Date(time).toISOString();
}

export function localValue(time) {
  return iso(time + jstOffset).slice(0, 16);
}

export function fromLocal(value) {
  return value ? Date.parse(value + "+09:00") : NaN;
}

export function dayStart(time) {
  return Math.floor((time + jstOffset) / dayMs) * dayMs - jstOffset;
}

export function localDay(time) {
  return new Date(time + jstOffset);
}

export function weekStart(time) {
  return dayStart(time) - ((localDay(time).getUTCDay() + 6) % 7) * dayMs;
}

export function shortDate(time) {
  const date = localDay(time);
  return (date.getUTCMonth() + 1) + "/" + date.getUTCDate();
}

export function monthAndDay(time) {
  const date = localDay(time);
  return (date.getUTCMonth() + 1) + "月" + date.getUTCDate() + "日";
}

export function fullDate(time) {
  const date = localDay(time);
  return date.getUTCFullYear() + "年" + (date.getUTCMonth() + 1) + "月" + date.getUTCDate() + "日";
}

export function timeLabel(time) {
  return localValue(time).slice(11);
}

export function spanLabel(start, end) {
  const from = shortDate(start) + " " + timeLabel(start);
  const to = (dayStart(start) === dayStart(end) ? "" : shortDate(end) + " ") + timeLabel(end);
  return from + " – " + to;
}

export function bookingTimes(booking) {
  return [Date.parse(booking.start), Date.parse(booking.end)];
}

export function isOverlapping(booking, { start, end }) {
  const [from, to] = bookingTimes(booking);
  return from < end && to > start;
}

export function reconcileReservation(records, range, id, reservation) {
  const updated = records.filter((record) => record.id !== id);
  if (!reservation || !isOverlapping(reservation, range)) return updated;
  updated.push(reservation);
  return updated.sort((left, right) => left.start.localeCompare(right.start) ||
    left.end.localeCompare(right.end) || left.id.localeCompare(right.id));
}

export function statusAt(booking, time) {
  const [start, end] = bookingTimes(booking);
  if (end <= time) return "終了";
  return start <= time ? "予約時間中" : "予約済み";
}

export function freeIntervals(bookings, range, now) {
  const bookedTimes = bookings.map(bookingTimes).sort(([left], [right]) => left - right);
  const intervals = [];
  let cursor = Math.max(range.start, floorToMinute(now));

  for (const [start, end] of bookedTimes) {
    if (end <= cursor) continue;
    if (start >= range.end) break;
    if (start > cursor) intervals.push({ start: cursor, end: start });
    cursor = end;
  }
  if (cursor < range.end) intervals.push({ start: cursor, end: range.end });
  return intervals;
}

export function timeAtHorizontalPoint(clientX, bounds, range) {
  const ratio = bounds.width ? (clientX - bounds.left) / bounds.width : 0;
  return range.start + Math.min(1, Math.max(0, ratio)) * (range.end - range.start);
}

export function timelineClickBooking(segment, gapEnd, keyboardStart, now, pointedTime) {
  const earliest = Math.max(segment.start, floorToMinute(now));
  if (earliest >= segment.end) return null;

  let start = keyboardStart >= earliest && keyboardStart < segment.end ? keyboardStart : earliest;
  if (pointedTime !== undefined) {
    const roundedTime = Math.floor(pointedTime / quarterHourMs) * quarterHourMs;
    start = Math.max(earliest, Math.min(segment.end - minuteMs, roundedTime));
  }
  return { start, end: Math.min(start + hourMs, gapEnd) };
}

export function timelineDragBooking(anchor, cursor, gap, now) {
  const earliest = Math.max(gap.start, floorToMinute(now));
  const from = Math.max(earliest, Math.min(anchor, cursor));
  const to = Math.min(gap.end, Math.max(anchor, cursor));
  if (from >= to) return null;

  return {
    start: Math.max(earliest, Math.floor(from / quarterHourMs) * quarterHourMs),
    end: Math.min(gap.end, Math.ceil(to / quarterHourMs) * quarterHourMs),
  };
}
