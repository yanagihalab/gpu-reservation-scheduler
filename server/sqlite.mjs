import { closeSync, mkdirSync, openSync, readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const migrationsDirectory = new URL("../drizzle/", import.meta.url);

function inTransaction(sqlite, operation) {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    sqlite.exec("COMMIT");
    return result;
  } catch (error) {
    if (sqlite.isTransaction) sqlite.exec("ROLLBACK");
    throw error;
  }
}

function migrate(sqlite) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS gpu_schema_migrations (
      filename TEXT PRIMARY KEY
    );
  `);
  const applied = sqlite.prepare("SELECT 1 FROM gpu_schema_migrations WHERE filename = ?");
  const record = sqlite.prepare("INSERT INTO gpu_schema_migrations (filename) VALUES (?)");
  const files = readdirSync(migrationsDirectory).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    inTransaction(sqlite, () => {
      if (applied.get(file)) return;
      sqlite.exec(readFileSync(new URL(file, migrationsDirectory), "utf8"));
      record.run(file);
    });
  }
}

// The reservation and telemetry handlers rely on transactional batches and
// the affected-row count, including for statements with RETURNING.
export function openSchedulerDatabase(filename) {
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    closeSync(openSync(filename, "a", 0o600));
  }
  const sqlite = new DatabaseSync(filename);
  try {
    sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
    migrate(sqlite);
  } catch (error) {
    sqlite.close();
    throw error;
  }

  const changeCounts = sqlite.prepare("SELECT total_changes() AS total, changes() AS affected");
  const owned = new WeakSet();
  function prepareStatement(statement, parameters = []) {
    function execute() {
      const before = changeCounts.get().total;
      const results = statement.all(...parameters).map((row) => ({ ...row }));
      const { total, affected } = changeCounts.get();
      return { success: true, results, meta: { changes: total === before ? 0 : affected } };
    }
    const query = {
      bind: (...values) => prepareStatement(statement, values),
      all: execute,
      run: execute,
      first: () => execute().results[0] ?? null,
    };
    owned.add(query);
    return query;
  }
  return {
    prepare: (sql) => prepareStatement(sqlite.prepare(sql)),
    batch(statements) {
      if (statements.some((query) => !owned.has(query))) {
        throw new TypeError("Batch statements must belong to the same database.");
      }
      return inTransaction(sqlite, () => statements.map((query) => query.all()));
    },
    close: () => sqlite.close(),
  };
}
