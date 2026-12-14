import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readServerConfig } from "../server/config.mjs";
import { openSchedulerDatabase } from "../server/sqlite.mjs";

test("the SQLite store applies migrations once and preserves committed rows", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gpu-db-test-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const filename = join(directory, "scheduler.sqlite");

  let db = openSchedulerDatabase(filename);
  try {
    db.prepare("INSERT INTO gpu_access_members (uid, username) VALUES (?, ?)").bind(10001, "test-user").run();
  } finally {
    db.close();
  }

  db = openSchedulerDatabase(filename);
  try {
    assert.deepEqual(db.prepare("SELECT username FROM gpu_access_members").first(), { username: "test-user" });
    assert.equal(db.prepare("SELECT COUNT(*) AS migrations FROM gpu_schema_migrations").first().migrations, 6);
  } finally {
    db.close();
  }
});

test("batches preserve changes() and roll back every statement on failure", (t) => {
  const db = openSchedulerDatabase(":memory:");
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO gpu_access_members (uid, username) VALUES (?, ?) RETURNING username");

  const [saved, observed] = db.batch([insert.bind(10001, "test-user"), db.prepare("SELECT changes() AS changes")]);
  assert.equal(saved.meta.changes, 1);
  assert.deepEqual(saved.results, [{ username: "test-user" }]);
  assert.deepEqual(observed.results, [{ changes: 1 }]);
  assert.equal(observed.meta.changes, 0);

  assert.throws(() => db.batch([insert.bind(10002, "other-user"), insert.bind(10002, "conflict")]));
  assert.deepEqual(db.prepare("SELECT uid FROM gpu_access_members").all().results, [{ uid: 10001 }]);
});

test("standalone administrator sign-in requires an authenticated HTTPS proxy", () => {
  assert.equal(readServerConfig({}).accessSettings.trustGateway, false);
  assert.throws(() => readServerConfig({ GPU_ACCESS_TRUST_GATEWAY: "1" }), /Administrator gateway/);
  assert.throws(() => readServerConfig({ GPU_PROXY_KEY: "x".repeat(32) }), /HTTPS/);
  const secured = readServerConfig({
    GPU_PUBLIC_ORIGIN: "https://gpu.example.test",
    GPU_PROXY_KEY: "x".repeat(32),
    GPU_ACCESS_TRUST_GATEWAY: "1",
    GPU_ACCESS_OWNER_EMAIL: "administrator@example.test",
    GPU_ACCESS_OWNER_USERNAME: "administrator",
  });
  assert.equal(secured.accessSettings.trustGateway, true);
  assert.equal(secured.proxyKeyHash.length, 32);
});
