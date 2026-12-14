import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dayStart,
  freeIntervals,
  fromLocal,
  isOverlapping,
  localValue,
  reconcileReservation,
  spanLabel,
  timeAtHorizontalPoint,
  timelineClickBooking,
  timelineDragBooking,
  weekStart,
} from "../public/reservation-calendar.js";

const at = (time) => fromLocal(`2026-12-15T${time}`);
const range = (start, end) => ({ start: at(start), end: at(end) });
const record = (start, end) => ({
  start: new Date(at(start)).toISOString(),
  end: new Date(at(end)).toISOString(),
});

test("days and weeks start at midnight in JST", () => {
  assert.equal(localValue(dayStart(at("03:20"))), "2026-12-15T00:00");
  assert.equal(localValue(weekStart(at("03:20"))), "2026-12-14T00:00");
  assert.equal(spanLabel(at("23:15"), fromLocal("2026-12-16T00:15")), "12/15 23:15 – 12/16 00:15");
});

test("adjacent reservations leave no overlap and free intervals exclude elapsed minutes", () => {
  const bookings = [record("10:00", "11:00"), record("11:00", "12:00")];
  assert.equal(isOverlapping(bookings[0], range("11:00", "12:00")), false);
  assert.deepEqual(freeIntervals(bookings, range("09:00", "13:00"), at("09:12") + 500),
    [range("09:12", "10:00"), range("12:00", "13:00")]);
});

test("click booking rounds the start and respects the end of a short free interval", () => {
  assert.deepEqual(timelineClickBooking(range("09:00", "10:00"), at("10:05"), at("09:00"), at("09:03"), at("09:37")),
    range("09:30", "10:05"));
  assert.deepEqual(timelineClickBooking(range("09:00", "10:00"), at("10:05"), at("09:15"), at("09:03")),
    range("09:15", "10:05"));
  assert.equal(timelineClickBooking(range("09:00", "10:00"), at("10:05"), at("09:15"), at("10:01")), null);
});

test("drag snaps outward in either direction and stops at the free interval", () => {
  const gap = range("09:07", "11:02");
  assert.deepEqual(timelineDragBooking(at("10:42"), at("09:26"), gap, at("09:10")), range("09:15", "10:45"));
  assert.deepEqual(timelineDragBooking(at("08:50"), at("11:08"), gap, at("09:10")), range("09:10", "11:02"));
  assert.equal(timelineDragBooking(at("08:50"), at("09:02"), gap, at("09:10")), null);
});

test("pointer positions outside the row stay within the displayed interval", () => {
  const bounds = { left: 100, width: 200 };
  assert.equal(timeAtHorizontalPoint(69, bounds, range("09:00", "10:00")), at("09:00"));
  assert.equal(timeAtHorizontalPoint(200, bounds, range("09:00", "10:00")), at("09:30"));
  assert.equal(timeAtHorizontalPoint(331, bounds, range("09:00", "10:00")), at("10:00"));
});

test("a successful change immediately replaces or removes the previous row", () => {
  const earlier = { id: "a", ...record("09:00", "10:00"), memo: "" };
  const later = { id: "b", ...record("10:00", "11:00"), memo: "" };
  const saved = { ...later, memo: "Updated" };
  const week = range("00:00", "23:59");
  assert.deepEqual(reconcileReservation([earlier, later], week, saved.id, saved), [earlier, saved]);
  assert.deepEqual(reconcileReservation([earlier, saved], week, saved.id, null), [earlier]);
  assert.deepEqual(reconcileReservation([earlier, saved], range("09:00", "10:00"), saved.id, saved), [earlier]);
});
