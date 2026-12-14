CREATE TABLE gpu_member_tags (
  uid INTEGER NOT NULL CHECK (uid BETWEEN 1 AND 4294967294),
  username TEXT NOT NULL,
  tag TEXT CHECK (tag IS NULL OR length(tag) BETWEEN 1 AND 60),
  PRIMARY KEY (uid, username)
);
--> statement-breakpoint
CREATE TABLE gpu_reservation_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  username TEXT NOT NULL,
  tag TEXT,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'canceled', 'released')),
  title TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK (end_at >= start_at),
  gpu_mask INTEGER NOT NULL CHECK (gpu_mask BETWEEN 1 AND 255)
);
--> statement-breakpoint
CREATE INDEX gpu_reservation_audit_timeline ON gpu_reservation_audit (at DESC, id DESC);
