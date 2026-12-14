CREATE TABLE reservations (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK (end_at > start_at),
  gpu_mask INTEGER NOT NULL CHECK (gpu_mask BETWEEN 1 AND 255),
  memo TEXT NOT NULL DEFAULT '' CHECK (length(memo) <= 300),
  revision INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX reservations_end_at ON reservations (end_at);
