/**
 * Regression tests for #226 — "Flashcard duplication/reset after syncing".
 *
 * A vault-wide sync used to delete every card it did not see in the current
 * vault scan, together with its scheduling state. On a device where Obsidian
 * Sync had not delivered a note yet (typically mobile), that wiped a whole
 * deck's progress; when the note arrived later the cards came back as if the
 * deck had been reset. A missing note now defers deletion for a grace period,
 * and a scan that looks incomplete refuses to delete anything.
 */

import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { JsonStore } from "../src/platform/core/store";
import { syncQuestionBank } from "../src/platform/integrations/sync/sync-engine";

class MemoryVault {
  files = new Map<string, { file: TFile; content: string }>();
  configDir = ".obsidian";
  adapter: unknown = null;

  getAbstractFileByPath(path: string) {
    return this.files.get(path)?.file || null;
  }

  async read(file: TFile): Promise<string> {
    const entry = this.files.get(file.path);
    if (!entry) throw new Error(`File not found: ${file.path}`);
    return entry.content;
  }

  async cachedRead(file: TFile): Promise<string> {
    return this.read(file);
  }

  async modify(file: TFile, content: string): Promise<void> {
    this.files.set(file.path, { file, content });
  }

  async process(file: TFile, fn: (data: string) => string): Promise<string> {
    const entry = this.files.get(file.path);
    if (!entry) throw new Error(`File not found: ${file.path}`);
    const result = fn(entry.content);
    entry.content = result;
    return result;
  }

  async create(path: string, content: string): Promise<TFile> {
    const file = new TFile();
    file.path = path;
    file.name = path.split("/").pop() || "";
    file.basename = file.name.replace(/\.md$/i, "");
    file.extension = file.name.split(".").pop() || "";
    this.files.set(path, { file, content });
    return file;
  }

  getMarkdownFiles(): TFile[] {
    return Array.from(this.files.values())
      .map((f) => f.file)
      .filter((f) => f.path.endsWith(".md"));
  }

  getFiles(): TFile[] {
    return Array.from(this.files.values()).map((f) => f.file);
  }
}

function makePlugin(vault: MemoryVault) {
  const fileManager = {
    trashFile: vi.fn(async () => {}),
  };
  const metadataCache = {
    getFirstLinkpathDest: vi.fn(() => null),
  };
  const plugin: any = {
    app: { vault, fileManager, metadataCache },
    manifest: { id: "" },
    settings: {
      indexing: { ignoreInCodeFences: false },
      storage: { deleteOrphanedImages: false },
    },
    saveAll: vi.fn(async () => {}),
    loadData: vi.fn(async () => ({})),
  };
  plugin.store = new JsonStore(plugin);
  return plugin;
}

const DAY = 24 * 60 * 60 * 1000;

describe("vault-wide sync keeps cards whose note is temporarily missing (#226)", () => {
  it("defers deletion and preserves scheduling state on the first missing scan", async () => {
    const vault = new MemoryVault();
    await vault.create("Decks/Keep.md", "Q | Other |\nA | Other |");
    await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    const plugin = makePlugin(vault);

    await syncQuestionBank(plugin);
    const cardId = Object.keys(plugin.store.data.cards)[0];
    expect(cardId).toBeDefined();
    const stateBefore = JSON.stringify(plugin.store.data.states[cardId]);

    // The note has not arrived on this device yet.
    vault.files.delete("Decks/Big.md");

    const res = await syncQuestionBank(plugin);

    expect(plugin.store.data.cards[cardId]).toBeDefined();
    expect(plugin.store.data.states[cardId]).toBeDefined();
    expect(JSON.stringify(plugin.store.data.states[cardId])).toBe(stateBefore);
    expect(plugin.store.data.cards[cardId].missingSince).toBeGreaterThan(0);
    expect(res.removed).toBe(0);
    expect(res.deferredRemovals).toBe(1);
  });

  it("deletes the card once the note has been missing for longer than the grace period", async () => {
    const vault = new MemoryVault();
    await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    await vault.create("Decks/Keep.md", "Q | Other |\nA | Other |");
    const plugin = makePlugin(vault);
    await syncQuestionBank(plugin);
    const cardId = Object.keys(plugin.store.data.cards)[0];

    vault.files.delete("Decks/Big.md");
    await syncQuestionBank(plugin);
    plugin.store.data.cards[cardId].missingSince = Date.now() - 8 * DAY;

    const res = await syncQuestionBank(plugin);
    expect(plugin.store.data.cards[cardId]).toBeUndefined();
    expect(plugin.store.data.states[cardId]).toBeUndefined();
    expect(res.removed).toBeGreaterThanOrEqual(1);
  });

  it("clears the missing marker when the note comes back", async () => {
    const vault = new MemoryVault();
    await vault.create("Decks/Keep.md", "Q | Other |\nA | Other |");
    await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    const plugin = makePlugin(vault);
    await syncQuestionBank(plugin);
    const cardId = Object.keys(plugin.store.data.cards)[0];

    const saved = vault.files.get("Decks/Big.md");
    expect(saved).toBeDefined();
    vault.files.delete("Decks/Big.md");
    await syncQuestionBank(plugin);
    expect(plugin.store.data.cards[cardId].missingSince).toBeGreaterThan(0);

    vault.files.set("Decks/Big.md", saved!);
    await syncQuestionBank(plugin);
    expect(plugin.store.data.cards[cardId]).toBeDefined();
    expect(plugin.store.data.cards[cardId].missingSince).toBeUndefined();
  });

  it("refuses to delete anything when the vault looks empty", async () => {
    const vault = new MemoryVault();
    await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    const plugin = makePlugin(vault);
    await syncQuestionBank(plugin);
    const cardId = Object.keys(plugin.store.data.cards)[0];

    vault.files.clear();
    const res = await syncQuestionBank(plugin);

    expect(plugin.store.data.cards[cardId]).toBeDefined();
    expect(res.removed).toBe(0);
    expect(res.deferredRemovals).toBe(1);
  });

  it("keeps cards when their note exists but could not be read", async () => {
    const vault = new MemoryVault();
    const file = await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    await vault.create("Decks/Other.md", "Q | Q2 |\nA | A2 |");
    const plugin = makePlugin(vault);
    await syncQuestionBank(plugin);
    const cardId = "111111111";

    const origRead = vault.cachedRead.bind(vault);
    vi.spyOn(vault, "cachedRead").mockImplementation(async (f: TFile) => {
      if (f.path === file.path) throw new Error("Disk error");
      return origRead(f);
    });

    const res = await syncQuestionBank(plugin);
    expect(plugin.store.data.cards[cardId]).toBeDefined();
    expect(plugin.store.data.cards[cardId].missingSince).toBeUndefined();
    expect(res.removed).toBe(0);
    vi.restoreAllMocks();
  });

  it("still deletes immediately when the note was read and the card is gone from it", async () => {
    const vault = new MemoryVault();
    const file = await vault.create("Decks/Big.md", "^learnkit-111111111\nQ | Q1 |\nA | A1 |");
    await vault.create("Decks/Keep.md", "Q | Other |\nA | Other |");
    const plugin = makePlugin(vault);
    await syncQuestionBank(plugin);
    expect(plugin.store.data.cards["111111111"]).toBeDefined();

    await vault.modify(file, "Just prose now, card removed");
    const res = await syncQuestionBank(plugin);

    expect(plugin.store.data.cards["111111111"]).toBeUndefined();
    expect(res.removed).toBeGreaterThanOrEqual(1);
  });
});
