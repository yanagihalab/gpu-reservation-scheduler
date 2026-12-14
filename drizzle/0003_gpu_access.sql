CREATE TABLE gpu_access_inventory (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  synced_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE gpu_access_members (
  uid INTEGER PRIMARY KEY CHECK (uid BETWEEN 1 AND 4294967294),
  username TEXT NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE gpu_access_credentials (
  token_hash TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'session')),
  uid INTEGER NOT NULL,
  username TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX gpu_access_credentials_expiry ON gpu_access_credentials (expires_at);
