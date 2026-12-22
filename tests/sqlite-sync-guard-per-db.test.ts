/**
 * Per-database vault sync validation (#223, #227, #230).
 *
 * `validateSyncedDb` used to require the flashcards `store_snapshot` table, so
 * coach.db, notes.db and tests.db were always rejected as "no-snapshot" and a
 * synced copy could never be adopted on the other device.
 */

import { describe, expect, it, vi } from "vitest";
import initSqlJs from "sql.js";
import type { Database } from "sql.js";
import type LearnKitPlugin from "../src/main";
import {
  readSyncedDbMeta,
  validateSyncedDb,
  validateSyncedDbFor,
} from "../src/platform/core/sqlite-sync-guard";
import { reconcileFromVaultSync } from "../src/platform/core/sqlite-store";

vi.mock("../src/platform/integrations/anki/anki-sql", async () => {
  const SQL = await initSqlJs();
  return { getSqlJs: vi.fn(async () => SQL) };
});

async function makeBytes(statements: string[], extraPages = 0): Promise<Uint8Array> {
  const SQL = await initSqlJs();
  const db: Database = new SQL.Database();
  for (const stmt of statements) db.run(stmt);
  if (extraPages > 0) {
    db.run("CREATE TABLE IF NOT EXISTS padding (id INTEGER PRIMARY KEY, blob TEXT);");
    for (let i = 0; i < extraPages; i += 1) {
      db.run("INSERT INTO padding(blob) VALUES (?)", ["x".repeat(200)]);
    }
  }
  const bytes = db.export();
  db.close();
  return bytes;
}

function coachDb(updatedAt: number | null, extra: string[] = []): Promise<Uint8Array> {
  const stmts = [
    "CREATE TABLE coach_plan (plan_id TEXT PRIMARY KEY, scope_type TEXT, scope_key TEXT, scope_name TEXT, plan_name TEXT, scope_data TEXT, exam_date_utc INTEGER, intensity TEXT, daily_flashcard_target INTEGER, daily_note_target INTEGER, status TEXT, updated_at INTEGER)",
    "INSERT INTO coach_plan(plan_id, scope_type, scope_key, scope_name, plan_name, scope_data, exam_date_utc, intensity, daily_flashcard_target, daily_note_target, status, updated_at) VALUES('p1','vault','','Vault','','',0,'balanced',0,0,'on-track', 1234)",
    ...extra,
  ];
  if (updatedAt !== null) {
    stmts.push("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    stmts.push(`INSERT INTO meta(key, value) VALUES('updated_at', '${updatedAt}')`);
  }
  return makeBytes(stmts, 40);
}

describe("per-database sync validation", () => {
  it("accepts a real coach.db and reads its logical timestamp", async () => {
    const bytes = await coachDb(5000);
    const result = await validateSyncedDb(bytes, "coach");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.meta.updatedAt).toBe(5000);
    expect((await readSyncedDbMeta(bytes, "coach"))?.updatedAt).toBe(5000);
  });

  it("accepts a legacy coach.db without a meta table, falling back to updated_at", async () => {
    const bytes = await coachDb(null, ["UPDATE coach_plan SET updated_at = 4321"]);
    const result = await validateSyncedDbFor("coach")(bytes);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.meta.updatedAt).toBe(4321);
  });

  it("accepts notes.db and tests.db with their own tables", async () => {
    const notes = await makeBytes([
      "CREATE TABLE note_state (note_id TEXT PRIMARY KEY, next_review_time INTEGER, updated_at INTEGER)",
      "INSERT INTO note_state VALUES ('A.md', 0, 777)",
    ], 40);
    const tests = await makeBytes([
      "CREATE TABLE tests (test_id TEXT PRIMARY KEY, label TEXT, source_summary TEXT, config_json TEXT, questions_json TEXT, created_at INTEGER, updated_at INTEGER)",
      "INSERT INTO tests VALUES ('t1','T','','{}','[]',1,888)",
    ], 40);

    const notesResult = await validateSyncedDb(notes, "notes");
    expect(notesResult.ok).toBe(true);
    if (notesResult.ok) expect(notesResult.meta.updatedAt).toBe(777);

    const testsResult = await validateSyncedDb(tests, "tests");
    expect(testsResult.ok).toBe(true);
    if (testsResult.ok) expect(testsResult.meta.updatedAt).toBe(888);
  });

  it("rejects a database that lacks the expected table for its kind", async () => {
    const notes = await makeBytes([
      "CREATE TABLE note_state (note_id TEXT PRIMARY KEY, next_review_time INTEGER, updated_at INTEGER)",
    ], 40);
    const asCoach = await validateSyncedDb(notes, "coach");
    expect(asCoach).toEqual({ ok: false, reason: "missing-table" });
  });

  it("still requires the flashcards snapshot for flashcards.db", async () => {
    const coachBytes = await coachDb(5000);
    const result = await validateSyncedDb(coachBytes, "flashcards");
    expect(result).toEqual({ ok: false, reason: "no-snapshot" });
  });

  it("rejects garbage bytes for any kind", async () => {
    const garbage = new TextEncoder().encode("x".repeat(2048));
    expect(await validateSyncedDb(garbage, "coach")).toEqual({ ok: false, reason: "not-sqlite" });
  });
});

describe("reconcileFromVaultSync uses the right validator per file name", () => {
  function makePlugin(entries: Record<string, { bytes: Uint8Array; mtime: number }>) {
    const writes: Array<{ path: string; bytes: Uint8Array }> = [];
    const adapter = {
      exists: async (path: string) => path in entries,
      stat: async (path: string) => (path in entries ? { mtime: entries[path].mtime } : null),
      readBinary: async (path: string) => entries[path].bytes.slice().buffer,
      writeBinary: async (path: string, data: ArrayBuffer) => {
        writes.push({ path, bytes: new Uint8Array(data) });
        entries[path] = { bytes: new Uint8Array(data), mtime: Date.now() };
      },
      mkdir: async () => {},
    };
    const plugin = {
      settings: { storage: { vaultSync: { enabled: true, folderPath: "LearnKit/" } } },
      app: { vault: { adapter, configDir: ".obsidian" } },
      manifest: { id: "learnkit" },
    } as unknown as LearnKitPlugin;
    return { plugin, writes, entries };
  }

  it("adopts a strictly newer synced coach.db", async () => {
    const local = ".obsidian/plugins/learnkit/scheduling/coach.db";
    const vault = "LearnKit/coach.db";
    const localBytes = await coachDb(1000);
    const vaultBytes = await coachDb(5000);
    const { plugin, writes, entries } = makePlugin({
      [local]: { bytes: localBytes, mtime: 1000 },
      [vault]: { bytes: vaultBytes, mtime: 2000 },
    });

    const adopted = await reconcileFromVaultSync(plugin, "coach.db", local);
    expect(adopted).toBe(true);
    expect(writes.map((w) => w.path)).toEqual([local]);
    expect(entries[local].bytes).toEqual(vaultBytes);
  });

  it("keeps the local coach.db when the synced one is older", async () => {
    const local = ".obsidian/plugins/learnkit/scheduling/coach.db";
    const vault = "LearnKit/coach.db";
    const localBytes = await coachDb(9000);
    const vaultBytes = await coachDb(5000);
    const { plugin, writes } = makePlugin({
      [local]: { bytes: localBytes, mtime: 9000 },
      [vault]: { bytes: vaultBytes, mtime: 9999 },
    });

    const adopted = await reconcileFromVaultSync(plugin, "coach.db", local);
    expect(adopted).toBe(false);
    expect(writes).toEqual([]);
  });
});
