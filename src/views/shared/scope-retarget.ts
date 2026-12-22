/**
 * @file src/views/shared/scope-retarget.ts
 * @summary Re-point note and folder scopes after a file or folder is renamed/moved.
 *
 *   Why this exists: `_retargetCardsAfterMove` only re-pointed card records.
 *   Coach plans (and saved scope presets) store the note path or folder path as
 *   their scope key, so renaming or moving a note left a single-note plan
 *   pointing at a path that no longer existed. Reported as "study plan not
 *   saving changes (single notes)" (#227).
 *
 * @exports
 *   - retargetScopeForMove
 *   - retargetScopesForMove
 */

export type RetargetableScope = {
  type: string;
  key: string;
  name?: string;
};

function cleanPath(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  return raw
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function basenameWithoutExt(path: string): string {
  const leaf = path.split("/").pop() ?? path;
  return leaf.replace(/\.md$/i, "");
}

/**
 * Re-point a single scope for an old → new path move.
 *
 * Returns the updated scope when it changed, or null when it is unaffected.
 * A `note` scope matches the exact path, and both `note` and `folder` scopes
 * match any path inside the moved folder (prefix match on a `/` boundary).
 */
export function retargetScopeForMove<T extends RetargetableScope>(
  scope: T,
  oldPath: string,
  newPath: string,
): T | null {
  const from = cleanPath(oldPath);
  const to = cleanPath(newPath);
  if (!from || !to || from === to) return null;
  if (!scope || (scope.type !== "note" && scope.type !== "folder")) return null;

  const key = cleanPath(scope.key);
  if (!key) return null;

  let nextKey: string | null = null;
  if (key === from) nextKey = to;
  else if (key.startsWith(`${from}/`)) nextKey = `${to}${key.slice(from.length)}`;
  if (!nextKey) return null;

  const next: T = { ...scope, key: nextKey };
  if (scope.type === "note") {
    next.name = basenameWithoutExt(nextKey);
  } else if (typeof scope.name === "string") {
    const name = cleanPath(scope.name);
    if (name === from) next.name = to;
    else if (name.startsWith(`${from}/`)) next.name = `${to}${name.slice(from.length)}`;
  }
  return next;
}

/** Re-point every affected scope in a list. */
export function retargetScopesForMove<T extends RetargetableScope>(
  scopes: readonly T[],
  oldPath: string,
  newPath: string,
): { scopes: T[]; changed: boolean } {
  let changed = false;
  const next = scopes.map((scope) => {
    const updated = retargetScopeForMove(scope, oldPath, newPath);
    if (!updated) return scope;
    changed = true;
    return updated;
  });
  return { scopes: next, changed };
}
