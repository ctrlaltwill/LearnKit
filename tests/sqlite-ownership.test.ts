/**
 * Regression tests for the shared coach / notes / tests databases (#227, #230).
 *
 * Before this, the plugin, the Coach view, the Tests view, the Notes view and
 * the analytics view each opened their OWN in-memory copy of the same sql.js
 * file. Closing any of them persisted its stale snapshot over the file and
 * erased plans or progress saved by another copy.
 */

import { describe, expect, it, vi } from "vitest";
import initSqlJs from "sql.js";
import type LearnKitPlugin from "../src/main";

vi.mock("../src/platform/integrations/anki/anki-sql", async () => {
  const SQL = await initSqlJs();
  return { getSqlJs: vi.fn(async () => SQL) };
});

vi.mock("../src/platform/core/sqlite-store", () => ({
  getSchedulingDirPath: vi.fn(() => ".learnkit/scheduling"),
  copyDbToVaultSyncFolder: vi.fn(async () => {}),
  reconcileFromVaultSync: vi.fn(async () => false),
}));

type FakeAdapter = {
  files: Map<string, Uint8Array>;
  writes: Array<{ path: string; bytes: Uint8Array }>;
  renames: Array<{ from: string; to: string }>;
  exists: ReturnType<typeof vi.fn>;
  mkdir: ReturnType<typeof vi.fn>;
  readBinary: ReturnType<typeof vi.fn>;
  writeBinary: ReturnType<typeof vi.fn>;
  rename: ReturnType<typeof vi.fn>;
};

function makeAdapter(initial: Record<string, Uint8Array> = {}): FakeAdapter {
  const files = new Map<string, Uint8Array>(Object.entries(initial));
  const writes: Array<{ path: string; bytes: Uint8Array }> = [];
  const renames: Array<{ from: string; to: string }> = [];
  const adapter: FakeAdapter = {
    files,
    writes,
    renames,
    exists: vi.fn(async (path: string) => files.has(path)),
    mkdir: vi.fn(async () => {}),
    readBinary: vi.fn(async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error(`missing ${path}`);
      return bytes.slice().buffer;
    }),
    writeBinary: vi.fn(async (path: string, data: ArrayBuffer) => {
      const bytes = new Uint8Array(data);
      files.set(path, bytes);
      writes.push({ path, bytes });
    }),
    rename: vi.fn(async (from: string, to: string) => {
      const bytes = files.get(from);
      if (!bytes) throw new Error(`missing ${from}`);
      files.set(to, bytes);
      files.delete(from);
      renames.push({ from, to });
    }),
  };
  return adapter;
}

function makePlugin(adapter: FakeAdapter): LearnKitPlugin {
  return {
    app: {
      vault: {
        adapter,
        configDir: ".obsidian",
      },
    },
    settings: {},
    manifest: { id: "learnkit", dir: ".obsidian/plugins/learnkit" },
  } as unknown as LearnKitPlugin;
}

function planRow(overrides: Record<string, unknown> = {}) {
  const now = 1_700_000_000_000;
  return {
    plan_id: "plan-1",
    scope_type: "note" as const,
    scope_key: "Old/Note.md",
    scope_name: "Note",
    plan_name: "Exam",
    scope_data: "",
    exam_date_utc: now + 10 * 24 * 60 * 60 * 1000,
    intensity: "balanced" as const,
    daily_flashcard_target: 5,
    daily_note_target: 1,
    status: "on-track" as const,
    updated_at: now,
    ...overrides,
  };
}

const { CoachPlanSqlite } = await import("../src/platform/core/coach-plan-sqlite");
const { NoteReviewSqlite } = await import("../src/platform/core/note-review-sqlite");
const { ExamTestsSqlite } = await import("../src/platform/core/exam-tests-sqlite");

describe("shared sqlite database ownership", () => {
  it("hands every caller the same instance per database kind", () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);
    expect(CoachPlanSqlite.forPlugin(plugin)).toBe(CoachPlanSqlite.forPlugin(plugin));
    expect(NoteReviewSqlite.forPlugin(plugin)).toBe(NoteReviewSqlite.forPlugin(plugin));
    expect(ExamTestsSqlite.forPlugin(plugin)).toBe(ExamTestsSqlite.forPlugin(plugin));
    expect(CoachPlanSqlite.forPlugin(plugin)).not.toBe(NoteReviewSqlite.forPlugin(plugin));
    expect(CoachPlanSqlite.forPlugin(plugin)).not.toBe(CoachPlanSqlite.forPlugin(makePlugin(makeAdapter())));
  });

  it("a save made through one handle is visible through another without closing", async () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);
    const a = CoachPlanSqlite.forPlugin(plugin);
    await a.open();
    a.upsertPlan(planRow());

    const b = CoachPlanSqlite.forPlugin(plugin);
    await b.open();
    expect(b.listPlans().map((p) => p.plan_id)).toEqual(["plan-1"]);
    await b.persist();

    const c = new CoachPlanSqlite(plugin);
    await c.open();
    expect(c.listPlans().map((p) => p.plan_id)).toEqual(["plan-1"]);
    c.discard();
  });

  it("close() does not rewrite an untouched snapshot over newer bytes on disk", async () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);

    const writer = new CoachPlanSqlite(plugin);
    await writer.open();
    writer.upsertPlan(planRow());
    await writer.persist();
    writer.discard();

    // Another instance writes a newer plan straight to the file.
    const newer = new CoachPlanSqlite(plugin);
    await newer.open();
    newer.upsertPlan(planRow({ plan_id: "plan-2", plan_name: "Newer" }));
    await newer.persist();
    newer.discard();
    const newerBytes = adapter.files.get(".learnkit/scheduling/coach.db")!;

    adapter.writes.length = 0;

    // A copy opened before the newer write, never mutated: closing it must
    // not overwrite the newer file with its stale in-memory snapshot.
    const stale = new CoachPlanSqlite(plugin);
    await stale.open();
    await stale.close();
    expect(adapter.writes).toEqual([]);
    expect(adapter.files.get(".learnkit/scheduling/coach.db")).toEqual(newerBytes);
  });

  it("persist() only writes when there are unsaved changes", async () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);
    const db = new CoachPlanSqlite(plugin);
    await db.open();
    await db.persist();
    expect(adapter.writes).toHaveLength(1);

    await db.persist();
    expect(adapter.writes).toHaveLength(1);

    db.incrementProgress(1, "note", "A.md", "note", 1);
    await db.persist();
    expect(adapter.writes).toHaveLength(2);

    await db.persist();
    expect(adapter.writes).toHaveLength(2);
    db.discard();
  });
});

describe("coach scope retarget after rename/move (#227)", () => {
  it("updates single-note scopes, multi-scope JSON and saved presets", async () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);
    const db = new CoachPlanSqlite(plugin);
    await db.open();

    db.upsertPlan(planRow());
    db.upsertPlan(
      planRow({
        plan_id: "plan-multi",
        scope_type: "folder",
        scope_key: "Old",
        scope_name: "Old",
        scope_data: JSON.stringify([
          { type: "note", key: "Old/Note.md", name: "Note" },
          { type: "folder", key: "Old", name: "Old" },
          { type: "tag", key: "med", name: "#med" },
        ]),
      }),
    );
    db.upsertSavedScopePreset({
      preset_id: "preset-1",
      name: "Mine",
      scopes_json: JSON.stringify([
        { type: "note", key: "Old/Note.md", name: "Note" },
        { type: "folder", key: "Old/Sub", name: "Old/Sub" },
      ]),
      created_at: 1,
      updated_at: 1,
    });

    const changed = db.retargetScopesAfterMove("Old/Note.md", "New/Renamed.md");
    expect(changed).toBe(3);

    const plans = db.listPlans();
    const single = plans.find((p) => p.plan_id === "plan-1")!;
    expect(single.scope_key).toBe("New/Renamed.md");
    expect(single.scope_name).toBe("Renamed");

    const multi = plans.find((p) => p.plan_id === "plan-multi")!;
    const parsed = JSON.parse(multi.scope_data) as Array<{ type: string; key: string; name: string }>;
    expect(parsed[0]).toEqual({ type: "note", key: "New/Renamed.md", name: "Renamed" });
    expect(parsed[1]).toEqual({ type: "folder", key: "Old", name: "Old" });
    expect(parsed[2]).toEqual({ type: "tag", key: "med", name: "#med" });

    const preset = db.listSavedScopePresets()[0];
    expect(JSON.parse(preset.scopes_json)[0]).toEqual({ type: "note", key: "New/Renamed.md", name: "Renamed" });

    await db.persist();
    db.discard();

    const reopened = new CoachPlanSqlite(plugin);
    await reopened.open();
    expect(reopened.listPlans().find((p) => p.plan_id === "plan-1")!.scope_key).toBe("New/Renamed.md");
    reopened.discard();
  });

  it("updates folder prefixes for a renamed folder", async () => {
    const adapter = makeAdapter();
    const plugin = makePlugin(adapter);
    const db = new CoachPlanSqlite(plugin);
    await db.open();

    db.upsertPlan(planRow({ scope_type: "folder", scope_key: "Old/Sub", scope_name: "Old/Sub" }));
    db.upsertPlan(planRow({ plan_id: "plan-2", scope_type: "note", scope_key: "Old/Sub/A.md", scope_name: "A" }));

    const changed = db.retargetScopesAfterMove("Old", "Renamed");
    expect(changed).toBe(2);
    const plans = db.listPlans();
    expect(plans.find((p) => p.plan_id === "plan-1")).toMatchObject({ scope_key: "Renamed/Sub", scope_name: "Renamed/Sub" });
    expect(plans.find((p) => p.plan_id === "plan-2")).toMatchObject({ scope_key: "Renamed/Sub/A.md", scope_name: "A" });
    db.discard();
  });
});

describe("corrupt local databases are quarantined instead of failing to load (#231)", () => {
  it("coach.db with garbage bytes is moved aside and a fresh store opens", async () => {
    const path = ".learnkit/scheduling/coach.db";
    const adapter = makeAdapter({ [path]: new TextEncoder().encode("not a sqlite database at all") });
    const plugin = makePlugin(adapter);
    const db = new CoachPlanSqlite(plugin);

    await expect(db.open()).resolves.toBeUndefined();
    expect(adapter.renames).toHaveLength(1);
    expect(adapter.renames[0].from).toBe(path);
    expect(adapter.renames[0].to).toContain(`${path}.corrupt-`);

    db.upsertPlan(planRow());
    expect(db.listPlans()).toHaveLength(1);
    await db.persist();
    db.discard();
  });

  it("notes.db and tests.db with garbage bytes are quarantined and open empty", async () => {
    const notesPath = ".learnkit/scheduling/notes.db";
    const testsPath = ".learnkit/scheduling/tests.db";
    const garbage = new TextEncoder().encode("garbage garbage garbage");
    const adapter = makeAdapter({ [notesPath]: garbage, [testsPath]: garbage });
    const plugin = makePlugin(adapter);

    const notes = new NoteReviewSqlite(plugin);
    await expect(notes.open()).resolves.toBeUndefined();
    expect(notes.getNoteState("Anything.md")).toBeNull();
    notes.discard();

    const tests = new ExamTestsSqlite(plugin);
    await expect(tests.open()).resolves.toBeUndefined();
    expect(tests.listTests()).toEqual([]);
    const id = tests.saveTest({
      label: "Still works",
      sourceSummary: "",
      configJson: "{}",
      questionsJson: "[]",
    });
    expect(id).toMatch(/^test-/);
    await tests.persist();
    tests.close();

    expect(adapter.renames.map((r) => r.from)).toEqual([notesPath, testsPath]);
  });
});
