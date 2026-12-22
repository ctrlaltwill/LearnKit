/**
 * @file src/platform/core/sqlite-open-guard.ts
 * @summary Safe opening of a local SQLite file, with corrupt-file quarantine.
 *
 *   Why this exists: opening a corrupt database with `new SQL.Database(bytes)`
 *   threw straight out of `onload()`, which surfaced as "LearnKit - failed to
 *   load" and left the plugin unusable until the plugin folder was restored
 *   (#231). A damaged local file is now moved aside (best-effort) so the user
 *   can still recover it by hand, and the plugin starts with a fresh database
 *   instead of refusing to load.
 *
 * @exports
 *   - openSqliteBytes
 *   - quarantineCorruptSqliteFile
 */

import type { Database, SqlJsStatic } from "sql.js";
import { hasSqliteHeader } from "./sqlite-sync-guard";

export type SqliteOpenOutcome =
  | { ok: true; db: Database; wasEmpty: boolean }
  | { ok: false; reason: "empty" | "not-sqlite" | "unreadable" | "corrupt" };

/**
 * Open database bytes, refusing anything whose `PRAGMA integrity_check` is not
 * `ok`. Never throws: the caller decides whether to quarantine and start fresh.
 */
export function openSqliteBytes(
  SQL: SqlJsStatic,
  bytes: Uint8Array | null | undefined,
): SqliteOpenOutcome {
  if (!bytes || bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (!hasSqliteHeader(bytes)) return { ok: false, reason: "not-sqlite" };

  let db: Database | null = null;
  try {
    db = new SQL.Database(bytes);
    const result = db.exec("PRAGMA integrity_check;");
    const value = String(result?.[0]?.values?.[0]?.[0] ?? "").toLowerCase();
    if (value !== "ok") {
      try {
        db.close();
      } catch {
        // ignore
      }
      return { ok: false, reason: "corrupt" };
    }
    return { ok: true, db, wasEmpty: false };
  } catch {
    try {
      db?.close();
    } catch {
      // ignore
    }
    return { ok: false, reason: "unreadable" };
  }
}

type QuarantineAdapter = {
  rename?: (oldPath: string, newPath: string) => Promise<void>;
  copy?: (oldPath: string, newPath: string) => Promise<void>;
  readBinary?: (path: string) => Promise<ArrayBuffer>;
  writeBinary?: (path: string, data: ArrayBuffer) => Promise<void>;
  exists?: (path: string) => Promise<boolean>;
};

/**
 * Preserve a corrupt database file next to the original before it is replaced.
 *
 * Tries `rename` (moves it out of the way) and falls back to copying the bytes
 * to `<path>.corrupt-<timestamp>`. Returns the backup path, or null when the
 * adapter cannot do either. Never throws.
 */
export async function quarantineCorruptSqliteFile(
  adapter: QuarantineAdapter | null | undefined,
  path: string,
): Promise<string | null> {
  if (!adapter) return null;
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    if (typeof adapter.rename === "function") {
      await adapter.rename(path, backup);
      return backup;
    }
    if (typeof adapter.copy === "function") {
      await adapter.copy(path, backup);
      return backup;
    }
    if (typeof adapter.readBinary === "function" && typeof adapter.writeBinary === "function") {
      const bytes = await adapter.readBinary(path);
      await adapter.writeBinary(backup, bytes);
      return backup;
    }
  } catch {
    // Best-effort: the caller still starts fresh and logs the corruption.
  }
  return null;
}
