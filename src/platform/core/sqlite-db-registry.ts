/**
 * @file src/platform/core/sqlite-db-registry.ts
 * @summary One open in-memory instance per (plugin, database) pair.
 *
 *   Why this exists: Coach, Notes and Tests each live in a sql.js database that
 *   is rewritten whole on every save. Before this registry, the plugin, the
 *   Coach view, the Notes view, the Tests view and the analytics view each
 *   opened their OWN in-memory copy of the same file. Whichever copy closed
 *   last wrote its stale snapshot over the file, erasing plans and progress
 *   saved by another copy (#230, #227).
 *
 *   Sharing the instance means every caller mutates the same in-memory database,
 *   so there is no stale snapshot to overwrite. Views no longer close the
 *   database when they close; the plugin closes them once on unload.
 *
 * @exports
 *   - SharedSqliteDb
 *   - sharedSqliteDb
 *   - hasSharedSqliteDb
 *   - closeSharedSqliteDbs
 */

export type SharedSqliteDb = {
  close(): Promise<void>;
};

const registry = new WeakMap<object, Map<string, SharedSqliteDb>>();

/** Return the shared instance for `plugin` + `key`, creating it on first use. */
export function sharedSqliteDb<T extends SharedSqliteDb>(
  plugin: object,
  key: string,
  create: () => T,
): T {
  let map = registry.get(plugin);
  if (!map) {
    map = new Map();
    registry.set(plugin, map);
  }
  const existing = map.get(key);
  if (existing) return existing as T;
  const created = create();
  map.set(key, created);
  return created;
}

export function hasSharedSqliteDb(plugin: object, key: string): boolean {
  return !!registry.get(plugin)?.has(key);
}

/**
 * Close and forget every shared database for `plugin`.
 *
 * Called once from `onunload`. `close()` on each database only writes when it
 * actually has unsaved changes, so an untouched database is never rewritten.
 */
export async function closeSharedSqliteDbs(plugin: object): Promise<void> {
  const map = registry.get(plugin);
  if (!map) return;
  registry.delete(plugin);
  for (const db of map.values()) {
    try {
      await db.close();
    } catch {
      // Best-effort teardown; the plugin is unloading.
    }
  }
}
