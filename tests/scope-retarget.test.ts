import { describe, expect, it } from "vitest";
import { retargetScopeForMove, retargetScopesForMove } from "../src/views/shared/scope-retarget";

describe("scope retarget on rename/move (#227)", () => {
  it("re-points an exact note scope and updates its display name", () => {
    const updated = retargetScopeForMove(
      { type: "note", key: "Study/Old Note.md", name: "Old Note" },
      "Study/Old Note.md",
      "Study/New Note.md",
    );
    expect(updated).toEqual({ type: "note", key: "Study/New Note.md", name: "New Note" });
  });

  it("re-points notes and folder scopes inside a renamed folder", () => {
    const scopes = [
      { type: "note", key: "Old/Sub/A.md", name: "A" },
      { type: "folder", key: "Old/Sub", name: "Old/Sub" },
      { type: "folder", key: "Old", name: "Old" },
      { type: "tag", key: "med", name: "#med" },
      { type: "vault", key: "", name: "Vault" },
    ];
    const result = retargetScopesForMove(scopes, "Old", "New");
    expect(result.changed).toBe(true);
    expect(result.scopes).toEqual([
      { type: "note", key: "New/Sub/A.md", name: "A" },
      { type: "folder", key: "New/Sub", name: "New/Sub" },
      { type: "folder", key: "New", name: "New" },
      { type: "tag", key: "med", name: "#med" },
      { type: "vault", key: "", name: "Vault" },
    ]);
  });

  it("does not match a sibling path that only shares a string prefix", () => {
    const updated = retargetScopeForMove(
      { type: "note", key: "Oldish/Note.md", name: "Note" },
      "Old",
      "New",
    );
    expect(updated).toBeNull();
  });

  it("leaves unrelated scopes untouched", () => {
    const result = retargetScopesForMove(
      [{ type: "folder", key: "Other", name: "Other" }, { type: "tag", key: "x", name: "#x" }],
      "Old",
      "New",
    );
    expect(result.changed).toBe(false);
    expect(result.scopes).toHaveLength(2);
  });
});
