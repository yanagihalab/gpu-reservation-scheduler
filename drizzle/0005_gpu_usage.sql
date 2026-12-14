CREATE TABLE gpu_usage_observations (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL CHECK (length(username) <= 128),
  gpu INTEGER NOT NULL CHECK (gpu BETWEEN 0 AND 7),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL CHECK (last_seen_at >= first_seen_at),
  is_open INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX gpu_usage_open_pair ON gpu_usage_observations (username, gpu) WHERE is_open = 1;
--> statement-breakpoint
CREATE INDEX gpu_usage_recent ON gpu_usage_observations (last_seen_at DESC, id DESC);
