/**
 * @file src/views/coach/coach-view.ts
 * @summary Module for coach view.
 *
 * @exports
 *  - LearnKitCoachView
 */

import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from "obsidian";
import * as React from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import type LearnKitPlugin from "../../main";
import { createViewHeader, type LearnKitHeader } from "../../platform/core/header";
import { log } from "../../platform/core/logger";
import { AOS_DURATION, MAX_CONTENT_WIDTH_PX, VIEW_TYPE_COACH } from "../../platform/core/constants";
import { setCssProps } from "../../platform/core/ui";
import { createTitleStripFrame } from "../../platform/core/view-primitives";
import type { Scope } from "../reviewer/types";
import { CoachPlanSqlite, type CoachIntensity, type CoachPlanRow } from "../../platform/core/coach-plan-sqlite";
import { NoteReviewSqlite } from "../../platform/core/note-review-sqlite";
import { cascadeAOSOnLoad, initAOS, resetAOS } from "../../platform/core/aos-loader";
import { CoachHealthPanel, CoachReadinessPanel, type ExamReadinessPoint } from "./coach-charts";
import { mountSearchPopoverList, type SearchPopoverOption } from "../shared/search-popover-list";
import { t } from "../../platform/translations/translator";
import { resolveInterfaceLocale } from "../../platform/translations/locale-registry";
import {
  rowToSavedScopePreset,
  scopeIdKeyFromIds,
  selectionMatchesPreset,
  serializeScopes,
} from "../shared/saved-scope-presets";
import {
  collectVaultTagAndPropertyPairs,
  encodePropertyPair,
} from "../shared/scope-metadata";
import { noteMatchesScope, notePathsForScopes, selectCardsForScopes } from "../shared/scope-selection";
import { computeDailyTargets } from "./coach-targets";
import { formatTimeAgo } from "../home/home-helpers";
import { forgetting_curve, generatorParameters } from "ts-fsrs";

const MS_DAY = 24 * 60 * 60 * 1000;

type PlannerStats = {
  dueCards: number;
  newCards: number;
  dueNotes: number;
};

type AggregateStats = PlannerStats & {
  totalCards: number;
};

type HealthStatus = {
  score: number;
  label: "ready" | "on-track" | "at-risk" | "behind";
  toneClass: string;
};



type WizardSlideDirection = "next" | "back" | null;

type ScopeOption = {
  label: string;
  scope: Scope;
};

function startOfDayUtc(ts: number): number {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

function daysLeftToExam(examDateUtc: number, now: number): number {
  const today = startOfDayUtc(now);
  const exam = startOfDayUtc(examDateUtc);
  return Math.max(1, Math.ceil((exam - today) / MS_DAY));
}

function intensityMultiplier(intensity: CoachIntensity): number {
  if (intensity === "relaxed") return 0.9;
  if (intensity === "aggressive") return 1.15;
  return 1;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function toTone(score: number): HealthStatus["toneClass"] {
  if (score >= 85) return "text-emerald-600";
  if (score >= 65) return "text-green-600";
  if (score >= 45) return "text-amber-600";
  return "text-red-600";
}

function toLabel(score: number): HealthStatus["label"] {
  if (score >= 85) return "ready";
  if (score >= 65) return "on-track";
  if (score >= 45) return "at-risk";
  return "behind";
}

function toScopeId(scope: Scope): string {
  return `${scope.type}::${scope.key}`;
}

function fromScopeId(scopeId: string, lookup: Map<string, Scope>): Scope | null {
  return lookup.get(scopeId) ?? null;
}

function intensityLabelToken(intensity: CoachIntensity): { token: string; fallback: string } {
  if (intensity === "balanced") return { token: "ui.view.coach.wizard.schedule.balanced", fallback: "Balanced" };
  if (intensity === "aggressive") return { token: "ui.view.coach.wizard.schedule.aggressive", fallback: "Aggressive" };
  return { token: "ui.view.coach.wizard.schedule.relaxed", fallback: "Relaxed" };
}

function formatDateForInput(ts: number): string {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function interfaceLocaleToIntl(locale: unknown): string {
  const resolved = resolveInterfaceLocale(locale);
  if (resolved === "en-gb") return "en-GB";
  if (resolved === "en-us") return "en-US";
  if (resolved === "zh-cn") return "zh-CN";
  return resolved;
}

function formatShortDate(ts: number, locale: unknown): string {
  return new Date(ts).toLocaleDateString(interfaceLocaleToIntl(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** Upper bound on simultaneous study plans (#198; was hard-coded to 4). */
const MAX_COACH_PLANS = 12;

function planScopeId(plan: CoachPlanRow): string {
  return plan.plan_id;
}

function formatScopePlanTitle(scopeName: string): { title: string; hierarchy: string } {
  const raw = String(scopeName || "").trim();
  if (!raw) return { title: "Study Plan", hierarchy: "" };
  const parts = raw.split("/").map((part) => part.trim()).filter(Boolean);
  const leaf = parts[parts.length - 1] || raw;
  return {
    title: leaf,
    hierarchy: parts.join(" / "),
  };
}

function formatFolderChipLabel(path: string): string {
  const normalized = String(path || "").trim();
  if (!normalized) return "Home";
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

function switcherStatusBadge(status: CoachPlanRow["status"]): {
  token: string;
  fallback: string;
  toneClass: "is-strong" | "is-mid" | "is-weak";
} {
  if (status === "behind") return { token: "ui.view.coach.status.behind", fallback: "Behind", toneClass: "is-weak" };
  if (status === "at-risk") {
    return { token: "ui.view.coach.status.needsAttention", fallback: "Needs Attention", toneClass: "is-mid" };
  }
  return { token: "ui.view.coach.status.onTrack", fallback: "On Track", toneClass: "is-strong" };
}

export class LearnKitCoachView extends ItemView {
  plugin: LearnKitPlugin;

  private _header: LearnKitHeader | null = null;
  private _rootEl: HTMLElement | null = null;
  private _shellEl: HTMLElement | null = null;
  private _coachDb: CoachPlanSqlite | null = null;
  private _notesDb: NoteReviewSqlite | null = null;
  private _chartsRoot: ReactRoot | null = null;
  private _readinessRoot: ReactRoot | null = null;
  private _didEntranceAos = false;
  private _suppressEntranceAosOnce = false;

  private _wizardVisible = false;
  private _wizardStep = 0;
  private _wizardSlide: WizardSlideDirection = null;
  private _wizardCardEl: HTMLElement | null = null;
  private _wizardStepperEl: HTMLElement | null = null;
  private _wizardPageEl: HTMLElement | null = null;
  private _searchQuery = "";
  private _selectedScopeIds = new Set<string>();
  private _scopeLookup = new Map<string, Scope>();
  /**
   * Scopes that must stay selectable in the wizard even when the option list
   * is capped: the plan being edited (#227) and scopes applied from a preset.
   */
  private _pinnedScopes = new Map<string, Scope>();
  private _examDateInput = "";
  private _intensity: CoachIntensity = "balanced";
  private _planName = "";
  private _wizardEditingPlanId: string | null = null;
  private _selectedPlanScopeId: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: LearnKitPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_COACH;
  }

  getDisplayText(): string {
    return "Coach";
  }

  getIcon(): string {
    return "target";
  }

  private _tx(token: string, fallback: string, vars?: Record<string, string | number>): string {
    return t(this.plugin.settings?.general?.interfaceLanguage, token, fallback, vars);
  }

  private _pluralSuffix(count: number): string {
    const locale = resolveInterfaceLocale(this.plugin.settings?.general?.interfaceLanguage);
    return locale.startsWith("en-") && count !== 1 ? "s" : "";
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.containerEl.addClass("learnkit");

    this._header = createViewHeader({
      view: this,
      plugin: this.plugin,
      onToggleWide: () => this._applyMaxWidth(),
    });
    this._header.install("coach");

    this._coachDb = CoachPlanSqlite.forPlugin(this.plugin);
    await this._coachDb.open();

    this._notesDb = NoteReviewSqlite.forPlugin(this.plugin);
    await this._notesDb.open();

    const defaultExamDate = Date.now() + (21 * MS_DAY);
    this._examDateInput = formatDateForInput(defaultExamDate);

    await this._render();

    // Auto-refresh when the user switches back to this tab so stale
    // progress / due-note counts are replaced with fresh disk data.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view === this) this.onRefresh();
      }),
    );

    const animationsEnabled = this.plugin.settings?.general?.enableAnimations ?? true;
    if (animationsEnabled) {
      window.setTimeout(() => {
        initAOS({
          duration: AOS_DURATION,
          easing: "ease-out",
          once: true,
          offset: 50,
        });
      }, 100);
    }
  }

  async onClose(): Promise<void> {
    this._header?.dispose();
    this._header = null;

    try {
      this._chartsRoot?.unmount();
    } catch {
      // no-op
    }
    this._chartsRoot = null;

    try {
      this._readinessRoot?.unmount();
    } catch {
      // no-op
    }
    this._readinessRoot = null;

    // The databases are shared with the plugin (one instance per database),
    // so closing the view only drops our references. Closing a private copy
    // here was what used to overwrite plans/progress saved elsewhere (#230/#227).
    this._coachDb = null;
    this._notesDb = null;

    this._rootEl = null;
    this._shellEl = null;
    this._didEntranceAos = false;
    resetAOS();
    await Promise.resolve();
  }

  onRefresh(): void {
    void this._reloadDbs().then(() => this._render());
  }

  setSuppressEntranceAosOnce(enabled: boolean): void {
    this._suppressEntranceAosOnce = !!enabled;
    if (!enabled || !this._rootEl) return;

    this._didEntranceAos = true;
    this._rootEl.querySelectorAll<HTMLElement>("[data-aos]").forEach((el) => {
      el.removeAttribute("data-aos");
      el.removeAttribute("data-aos-delay");
      el.removeAttribute("data-aos-duration");
      el.removeAttribute("data-aos-anchor-placement");
      el.classList.add("aos-animate", "learnkit-aos-fallback", "learnkit-aos-fallback");
    });
  }

  /**
   * Make sure both shared SQLite databases are open. Because every surface
   * uses the same in-memory instance, anything written elsewhere (plugin,
   * note review, tests) is already visible here.
   */
  private async _reloadDbs(): Promise<void> {
    try {
      this._notesDb = NoteReviewSqlite.forPlugin(this.plugin);
      await this._notesDb.open();
    } catch (e: unknown) { log.swallow("open notesDb", e); }
    try {
      this._coachDb = CoachPlanSqlite.forPlugin(this.plugin);
      await this._coachDb.open();
    } catch (e: unknown) { log.swallow("open coachDb", e); }
  }

  private _applyMaxWidth(): void {
    if (this.plugin.isWideMode) this.containerEl.setAttribute("data-learnkit-wide", "1");
    else this.containerEl.removeAttribute("data-learnkit-wide");

    if (!this._rootEl) return;
    const maxWidth = this.plugin.isWideMode ? "100%" : MAX_CONTENT_WIDTH_PX;
    if (this._rootEl) setCssProps(this._rootEl, "--lk-home-max-width", maxWidth);
  }

  private _allFiles(): TFile[] {
    return this.app.vault.getMarkdownFiles();
  }

  private _scopeFromParts(scopeType: string, scopeKey: string, scopeName: string): Scope {
    if (scopeType === "folder") return { type: "folder", key: scopeKey, name: scopeName || scopeKey || "Folder" };
    if (scopeType === "note") return { type: "note", key: scopeKey, name: scopeName || scopeKey || "Note" };
    if (scopeType === "group") return { type: "group", key: scopeKey, name: scopeName || scopeKey || "Group" };
    if (scopeType === "tag") return { type: "tag", key: scopeKey, name: scopeName || `#${scopeKey}` || "Tag" };
    if (scopeType === "property") return { type: "property", key: scopeKey, name: scopeName || scopeKey || "Property" };
    return { type: "vault", key: "", name: scopeName || this.app.vault.getName() || "Vault" };
  }

  private _scopeOptions(): ScopeOption[] {
    const options: ScopeOption[] = [];
    const allFiles = this._allFiles();

    options.push({
      label: `Vault: ${this.app.vault.getName()} (${allFiles.length})`,
      scope: { type: "vault", key: "", name: this.app.vault.getName() || "Vault" },
    });

    const folderSet = new Set<string>();
    for (const file of allFiles) {
      const slash = file.path.lastIndexOf("/");
      if (slash >= 0) folderSet.add(file.path.slice(0, slash));
    }

    for (const folder of Array.from(folderSet).sort((a, b) => a.localeCompare(b))) {
      const count = allFiles.filter((file) => file.path.startsWith(`${folder}/`)).length;
      options.push({
        label: `Folder: ${folder} (${count})`,
        scope: { type: "folder", key: folder, name: folder },
      });
    }

    for (const file of allFiles.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 2500)) {
      options.push({
        label: `Note: ${file.basename}`,
        scope: { type: "note", key: file.path, name: file.basename },
      });
    }

    const metadata = collectVaultTagAndPropertyPairs(this.app, allFiles);
    for (const tag of metadata.tags.slice(0, 1500)) {
      options.push({
        label: `Tag: ${tag.display} (${tag.count})`,
        scope: { type: "tag", key: tag.token, name: `#${tag.token}` },
      });
    }

    for (const pair of metadata.properties.slice(0, 2000)) {
      options.push({
        label: `${pair.displayKey}: ${pair.displayValue} (${pair.count})`,
        scope: {
          type: "property",
          key: encodePropertyPair({ key: pair.key, value: pair.value }),
          name: `${pair.displayKey}: ${pair.displayValue}`,
        },
      });
    }

    const previousLookup = new Map(this._scopeLookup);
    this._scopeLookup.clear();
    for (const option of options) {
      this._scopeLookup.set(toScopeId(option.scope), option.scope);
    }

    // Keep stored/selected scopes resolvable even when they fall outside the
    // option caps above. Otherwise editing a plan silently dropped them (#227).
    const ensureScope = (scope: Scope): void => {
      const id = toScopeId(scope);
      if (this._scopeLookup.has(id)) return;
      this._scopeLookup.set(id, scope);
      const label = scope.type === "note"
        ? `Note: ${scope.name || scope.key}`
        : scope.type === "folder"
          ? `Folder: ${scope.key}`
          : scope.name || scope.key;
      options.push({ label, scope });
    };
    for (const scope of this._pinnedScopes.values()) ensureScope(scope);
    for (const id of this._selectedScopeIds) {
      const previous = previousLookup.get(id);
      if (previous) ensureScope(previous);
    }

    return options;
  }

  private _cardsInScope(scope: Scope): Array<{ id: string; sourceNotePath: string; stage: string; due: number; buriedUntil?: number | null }> {
    // Shared selector: the same rules the reviewer uses, so the counts shown on
    // a plan card are exactly what "Study flashcards" will open (#225).
    const states = this.plugin.store.data.states || {};

    return selectCardsForScopes(this.plugin, [scope])
      .map((card) => {
        const st = states[String(card.id)] || { stage: "new", due: 0 };
        return {
          id: String(card.id),
          sourceNotePath: String(card.sourceNotePath || ""),
          stage: String(st.stage || "new"),
          due: Number(st.due || 0),
          buriedUntil: typeof (st as { buriedUntil?: unknown }).buriedUntil === "number"
            ? Number((st as { buriedUntil?: number }).buriedUntil)
            : null,
        };
      });
  }

  private _dueNoteIdsInScope(scope: Scope, now: number): string[] {
    if (!this._notesDb) return [];
    const ids = this._notesDb.listDueNoteIds(now, 1000000);
    if (scope.type === "vault") return ids;

    const allowed = notePathsForScopes(this.plugin, [scope]);
    return ids.filter((path) => allowed.has(path));
  }

  private _computeStats(scope: Scope, now: number): PlannerStats {
    const cards = this._cardsInScope(scope);
    let dueCards = 0;
    let newCards = 0;

    for (const c of cards) {
      if (c.stage === "suspended") continue;
      if (c.stage === "new") {
        newCards += 1;
        continue;
      }

      const buried = typeof c.buriedUntil === "number" && c.buriedUntil > now;
      if (buried) continue;

      if (Number.isFinite(c.due) && c.due <= now) dueCards += 1;
    }

    const dueNotes = this._dueNoteIdsInScope(scope, now).length;
    return { dueCards, newCards, dueNotes };
  }

  /**
   * Recompute stored daily targets for plans that were created with the old
   * due-based formula, which collapsed to 1 on most decks (#225).
   *
   * Only writes when a number actually changes, so this does not churn the
   * database or trigger needless vault sync copies on every render. It exists so
   * existing plans heal without the user having to recreate them.
   */
  private async _healPlanTargets(plans: CoachPlanRow[]): Promise<CoachPlanRow[]> {
    if (!this._coachDb || !plans.length) return plans;

    const now = Date.now();
    const healed: CoachPlanRow[] = [];
    let changed = false;

    for (const plan of plans) {
      const storedCards = Math.max(0, Number(plan.daily_flashcard_target) || 0);
      const storedNotes = Math.max(0, Number(plan.daily_note_target) || 0);

      let next = plan;
      try {
        const scopes = this._scopesForPlan(plan);
        const targets = computeDailyTargets({
          totalCards: selectCardsForScopes(this.plugin, scopes).length,
          totalNotes: this._notesInScopeCount(scopes),
          daysLeft: daysLeftToExam(Number(plan.exam_date_utc) || now, now),
          multiplier: intensityMultiplier(plan.intensity),
        });

        if (targets.cards !== storedCards || targets.notes !== storedNotes) {
          next = {
            ...plan,
            daily_flashcard_target: targets.cards,
            daily_note_target: targets.notes,
            updated_at: now,
          };
          this._coachDb.upsertPlan(next);
          changed = true;
          log.info(
            `coach: plan ${plan.plan_id} daily target ${storedCards}/${storedNotes} -> ${targets.cards}/${targets.notes}`,
          );
        }
      } catch (e) {
        log.swallow("heal coach plan targets", e);
      }

      healed.push(next);
    }

    if (changed) await this._coachDb.persist();
    return healed;
  }

  /**
   * How many notes the plan covers, whether they are due or not.
   *
   * Note review walks every markdown file in the plan's scopes, so this is the
   * size the daily note target should be spread over.
   */
  private _notesInScopeCount(scopes: Scope[]): number {
    if (!scopes.length) return 0;
    const files = this.app.vault.getMarkdownFiles();
    let count = 0;
    for (const file of files) {
      if (scopes.some((scope) => noteMatchesScope(this.app, scope, file.path))) count += 1;
    }
    return count;
  }

  private _computeAggregateStats(scopes: Scope[], now: number): AggregateStats {    const cardMap = new Map<string, { stage: string; due: number; buriedUntil: number | null }>();
    const dueNotes = new Set<string>();

    for (const scope of scopes) {
      for (const card of this._cardsInScope(scope)) {
        if (!cardMap.has(card.id)) {
          cardMap.set(card.id, {
            stage: card.stage,
            due: card.due,
            buriedUntil: typeof card.buriedUntil === "number" ? card.buriedUntil : null,
          });
        }
      }
      for (const noteId of this._dueNoteIdsInScope(scope, now)) dueNotes.add(noteId);
    }

    let dueCards = 0;
    let newCards = 0;

    for (const card of cardMap.values()) {
      if (card.stage === "suspended") continue;
      if (card.stage === "new") {
        newCards += 1;
        continue;
      }
      const buried = typeof card.buriedUntil === "number" && card.buriedUntil > now;
      if (buried) continue;
      if (Number.isFinite(card.due) && card.due <= now) dueCards += 1;
    }

    return {
      dueCards,
      newCards,
      dueNotes: dueNotes.size,
      totalCards: cardMap.size,
    };
  }

  private _computeHealth(
    stats: AggregateStats,
    daysLeft: number,
    dailyFlashTarget: number,
    dailyNoteTarget: number,
    avgRetention: number,
    totalNotes: number,
    reviewedNoteCount: number,
    avgNoteRetention: number,
  ) {
    // Flashcard health: blend studied-card mastery with time-feasibility
    // for unstudied cards.  Studied portion weighted by FSRS retrievability;
    // unstudied portion weighted by whether there is enough time to learn
    // them before exam day (dampened by 0.75 because capacity ≠ knowledge).
    const studiedCards = Math.max(0, stats.totalCards - stats.newCards);
    const studiedFrac = clamp01(studiedCards / Math.max(1, stats.totalCards));
    const unstudiedFrac = 1 - studiedFrac;
    const workLeft = Math.max(1, stats.dueCards + stats.newCards);
    const flashCapacity = daysLeft * Math.max(1, dailyFlashTarget);
    const flashFeasibility = clamp01(flashCapacity / workLeft);
    const flashScore = Math.round(
      clamp01(studiedFrac * avgRetention + unstudiedFrac * flashFeasibility * 0.75) * 100,
    );

    // Note health: same structure — reviewed-note mastery + feasibility
    // for unreviewed notes.
    const reviewedNoteFrac = clamp01(reviewedNoteCount / Math.max(1, totalNotes));
    const unreviewedNoteFrac = 1 - reviewedNoteFrac;
    const unreviewedNotes = Math.max(1, totalNotes - reviewedNoteCount);
    const noteCapacity = daysLeft * Math.max(1, dailyNoteTarget);
    const noteFeasibility = clamp01(noteCapacity / unreviewedNotes);
    const noteScore = Math.round(
      clamp01(reviewedNoteFrac * avgNoteRetention + unreviewedNoteFrac * noteFeasibility * 0.75) * 100,
    );

    // Exam health: weighted composite of flash and note health.
    const examScore = Math.round(
      clamp01((flashScore / 100) * 0.55 + (noteScore / 100) * 0.45) * 100,
    );

    const flash: HealthStatus = { score: flashScore, label: toLabel(flashScore), toneClass: toTone(flashScore) };
    const note: HealthStatus = { score: noteScore, label: toLabel(noteScore), toneClass: toTone(noteScore) };
    const exam: HealthStatus = { score: examScore, label: toLabel(examScore), toneClass: toTone(examScore) };

    return { flash, note, exam };
  }

  private _computeHealthForPlan(
    plan: CoachPlanRow,
    now: number,
  ): { flash: HealthStatus; note: HealthStatus; exam: HealthStatus } {
    const scope = this._scopeFromParts(plan.scope_type, plan.scope_key, plan.scope_name);
    const allScopes = this._scopesForPlan(plan);
    const stats = this._computeAggregateStats(allScopes, now);
    const daysLeft = daysLeftToExam(plan.exam_date_utc, now);
    const dailyFlashTarget = Math.max(0, plan.daily_flashcard_target);
    const dailyNoteTarget = Math.max(0, plan.daily_note_target);
    const totalCards = allScopes.length > 1
      ? allScopes.reduce((sum, s) => sum + this._cardsInScope(s).length, 0)
      : this._cardsInScope(scope).length;

    const aggregate: AggregateStats = {
      dueCards: stats.dueCards,
      newCards: stats.newCards,
      dueNotes: stats.dueNotes,
      totalCards: Math.max(1, totalCards),
    };

    // Compute average FSRS retrievability for in-scope cards
    const cardStates = this.plugin.store.data.states || {};
    const schedulingCfg = this.plugin.settings?.scheduling;
    const requestRetention = Math.max(0.8, Math.min(0.97, Number(schedulingCfg?.requestRetention) || 0.9));
    const fsrsParams = generatorParameters({ request_retention: requestRetention });
    const scopeCards = allScopes.length > 1
      ? allScopes.flatMap((s) => this._cardsInScope(s))
      : this._cardsInScope(scope);
    let retSum = 0;
    let retCount = 0;
    for (const sc of scopeCards) {
      const st = cardStates[sc.id];
      if (!st || st.stage === "new" || st.stage === "suspended") continue;
      const stability = Number(st.stabilityDays ?? 0);
      const lastReviewed = Number(st.lastReviewed ?? 0);
      if (stability <= 0 || lastReviewed <= 0) continue;
      const elapsed = Math.max(0, (now - lastReviewed) / MS_DAY);
      retSum += forgetting_curve(fsrsParams.w, elapsed, stability);
      retCount += 1;
    }
    const avgRetention = retCount > 0 ? retSum / retCount : 0;

    // Compute note review coverage + average note retention
    const dayUtc = startOfDayUtc(now);
    const progress = this._coachDb?.getProgress(dayUtc, plan.scope_type, plan.scope_key);
    const allNoteIds = allScopes.length > 1
      ? [...new Set(allScopes.flatMap((s) => this._dueNoteIdsInScope(s, now)))]
      : this._dueNoteIdsInScope(scope, now);
    const totalNotes = Math.max(1, allNoteIds.length);
    const reviewedNoteCount = progress?.note ?? 0;
    const avgNoteRetention = reviewedNoteCount > 0 ? requestRetention : 0;

    return this._computeHealth(
      aggregate,
      daysLeft,
      dailyFlashTarget,
      dailyNoteTarget,
      avgRetention,
      totalNotes,
      reviewedNoteCount,
      avgNoteRetention,
    );
  }

  private async _upsertPlan(
    scope: Scope,
    examDateUtc: number,
    intensity: CoachIntensity,
    planName = "",
    scopes: Scope[] = [],
    planId?: string,
  ): Promise<void> {
    if (!this._coachDb) return;

    const allScopes = scopes.length > 0 ? scopes : [scope];
    const now = Date.now();
    const stats = this._computeAggregateStats(allScopes, now);
    const days = daysLeftToExam(examDateUtc, now);
    const mul = intensityMultiplier(intensity);

    // Pace to get through the plan, not the handful of cards that happen to be
    // due today (#225). Due-based maths collapsed to 1 on any deck scheduled ahead.
    const targets = computeDailyTargets({
      totalCards: stats.totalCards,
      totalNotes: this._notesInScopeCount(allScopes),
      daysLeft: days,
      multiplier: mul,
    });
    const dailyFlashcardTarget = targets.cards;
    const dailyNoteTarget = targets.notes;

    const scopeData = allScopes.length > 1
      ? JSON.stringify(allScopes.map((s) => ({ type: s.type, key: s.key, name: s.name })))
      : "";

    // Build a temporary plan row so _computeHealthForPlan can derive status
    const randomUuid = typeof window !== "undefined" ? window.crypto?.randomUUID?.() : undefined;
    const tempPlan: CoachPlanRow = {
      plan_id: planId || (randomUuid ?? `plan-${now}-${Math.random().toString(36).slice(2, 9)}`),
      scope_type: scope.type,
      scope_key: scope.key,
      scope_name: scope.name,
      plan_name: planName,
      scope_data: scopeData,
      exam_date_utc: examDateUtc,
      intensity,
      daily_flashcard_target: dailyFlashcardTarget,
      daily_note_target: dailyNoteTarget,
      status: "on-track", // placeholder — overwritten below
      updated_at: now,
    };

    // Derive plan status from exam health score (consistent with health bars)
    const health = this._computeHealthForPlan(tempPlan, now);
    const examLabel = health.exam.label;
    const status: CoachPlanRow["status"] =
      examLabel === "ready" || examLabel === "on-track" ? "on-track"
      : examLabel === "at-risk" ? "at-risk"
      : "behind";
    tempPlan.status = status;

    // Only write when something actually changed. Re-saving an identical plan
    // on every render marked the database dirty and churned vault sync copies.
    const existing = this._coachDb.listPlans().find((entry) => entry.plan_id === tempPlan.plan_id) ?? null;
    const unchanged = !!existing
      && existing.scope_type === tempPlan.scope_type
      && existing.scope_key === tempPlan.scope_key
      && existing.scope_name === tempPlan.scope_name
      && existing.plan_name === tempPlan.plan_name
      && existing.scope_data === tempPlan.scope_data
      && existing.exam_date_utc === tempPlan.exam_date_utc
      && existing.intensity === tempPlan.intensity
      && existing.daily_flashcard_target === tempPlan.daily_flashcard_target
      && existing.daily_note_target === tempPlan.daily_note_target
      && existing.status === tempPlan.status;
    if (unchanged) return;

    this._coachDb.upsertPlan(tempPlan);

    await this._coachDb.persist();
  }

  private _scopesForPlan(plan: CoachPlanRow): Scope[] {
    if (plan.scope_data) {
      try {
        const parsed = JSON.parse(plan.scope_data) as Array<{ type: string; key: string; name: string }>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((s) => this._scopeFromParts(s.type, s.key, s.name));
        }
      } catch {
        // fall through
      }
    }
    return [this._scopeFromParts(plan.scope_type, plan.scope_key, plan.scope_name)];
  }

  private _renderEmptyCta(host: HTMLElement): void {
    const card = host.createDiv({ cls: "card learnkit-coach-cta-card learnkit-coach-cta-card" });
    card.createEl("h3", { text: this._tx("ui.view.coach.empty.title", "Create your first exam plan") });
    card.createEl("p", {
      text: this._tx(
        "ui.view.coach.empty.body",
        "Build a custom study plan with focused targets on notes and folders within your vault. Study coach will develop a unique, tailored plan to ensure you are ready for exam day.",
      ),
    });

    const cta = card.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-accent learnkit-btn-accent",
      text: this._tx("ui.view.coach.empty.cta", "Get started"),
    });
    cta.type = "button";
    cta.addEventListener("click", () => {
      this._openCreateWizard();
      void this._render();
    });
  }

  private _resetWizardDraft(): void {
    const defaultExamDate = Date.now() + (21 * MS_DAY);
    this._wizardVisible = false;
    this._wizardStep = 0;
    this._wizardSlide = "back";
    this._searchQuery = "";
    this._planName = "";
    this._selectedScopeIds.clear();
    this._pinnedScopes.clear();
    this._wizardEditingPlanId = null;
    this._examDateInput = formatDateForInput(defaultExamDate);
    this._intensity = "balanced";
  }

  private _openCreateWizard(): void {
    this._resetWizardDraft();
    this._wizardVisible = true;
    this._wizardStep = 0;
    this._wizardSlide = "next";
  }

  private _openEditContentWizard(plan: CoachPlanRow): void {
    this._resetWizardDraft();
    this._wizardVisible = true;
    this._wizardStep = 0;
    this._wizardSlide = null;
    this._wizardEditingPlanId = plan.plan_id;
    this._planName = String(plan.plan_name || "").trim();
    this._examDateInput = formatDateForInput(plan.exam_date_utc);
    this._intensity = plan.intensity;

    const scopes = this._scopesForPlan(plan);
    for (const scope of scopes) {
      const scopeId = toScopeId(scope);
      // Keep the stored scope even if the option list is capped (#227).
      this._pinnedScopes.set(scopeId, scope);
      this._selectedScopeIds.add(scopeId);
    }
  }

  private _latestCardReviewAtMs(scopes: Scope[]): number {
    const states = this.plugin.store.data.states || {};
    const seen = new Set<string>();
    let latest = 0;
    for (const scope of scopes) {
      for (const card of this._cardsInScope(scope)) {
        if (seen.has(card.id)) continue;
        seen.add(card.id);
        const st = states[card.id];
        const lastReviewed = Number(st?.lastReviewed || 0);
        if (Number.isFinite(lastReviewed) && lastReviewed > latest) latest = lastReviewed;
      }
    }
    return latest;
  }

  private _renderWizard(shell: HTMLElement, options: ScopeOption[], hasExistingPlans: boolean): void {
    const card = shell.createDiv({ cls: "card learnkit-coach-wizard-card learnkit-coach-wizard-card" });
    const isEditingContent = !!this._wizardEditingPlanId;
    const coachLabel = this._tx("ui.view.coach.title", "Coach");
    const backToCoachLabel = this._tx("ui.view.coach.wizard.backToCoach", "Back to {coach}", { coach: coachLabel });
    if (isEditingContent && this._wizardStep !== 0) this._wizardStep = 0;

    if (hasExistingPlans && !isEditingContent) {
      const exitBtn = card.createEl("button", { cls: "learnkit-btn-toolbar learnkit-btn-toolbar h-9 flex items-center gap-2 equal-height-btn learnkit-btn-exit-sm learnkit-btn-exit-sm learnkit-btn-top-right learnkit-btn-top-right" });
      exitBtn.type = "button";
      exitBtn.ariaLabel = this._tx("ui.view.coach.wizard.exitPlanCreator", "Exit plan creator");
      const exitIcon = exitBtn.createSpan({ cls: "inline-flex items-center justify-center learnkit-btn-icon learnkit-btn-icon" });
      setIcon(exitIcon, "x");
      exitBtn.addEventListener("click", () => {
        this._resetWizardDraft();
        void this._render();
      });
    }

    const stepperHost = isEditingContent
      ? card.createDiv({ cls: "learnkit-coach-wizard-topline learnkit-coach-wizard-topline" })
      : card;
    const stepper = stepperHost.createDiv({ cls: "learnkit-coach-stepper learnkit-coach-stepper" });
    if (isEditingContent) {
      const topRight = stepperHost.createDiv({ cls: "learnkit-coach-wizard-topline-right learnkit-coach-wizard-topline-right" });
      const backToCoachBtn = topRight.createEl("button", {
        cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2 learnkit-scope-clear-btn learnkit-scope-clear-btn",
        attr: {
          type: "button",
          "aria-label": backToCoachLabel,
          "data-tooltip-position": "top",
        },
      });
      const iconWrap = backToCoachBtn.createSpan({ cls: "inline-flex items-center justify-center" });
      setIcon(iconWrap, "x");
      backToCoachBtn.addEventListener("click", () => {
        this._resetWizardDraft();
        void this._render();
      });
    }

    this._wizardCardEl = card;
    this._wizardStepperEl = stepper;
    const stepLabels = isEditingContent
      ? [this._tx("ui.view.coach.wizard.step.editScope", "Edit scope")]
      : [
        this._tx("ui.view.coach.wizard.step.topics", "Topics"),
        this._tx("ui.view.coach.wizard.step.schedule", "Schedule"),
        this._tx("ui.view.coach.wizard.step.review", "Review"),
      ];
    stepLabels.forEach((label, idx) => {
      const step = stepper.createDiv({ cls: "learnkit-coach-step-item learnkit-coach-step-item" });
      const dot = step.createDiv({ cls: "learnkit-coach-step-dot learnkit-coach-step-dot" });
      if (idx < this._wizardStep) dot.classList.add("is-done");
      else if (idx === this._wizardStep) dot.classList.add("is-active");
      step.createDiv({ cls: "learnkit-coach-step-label learnkit-coach-step-label", text: label });
      if (idx < stepLabels.length - 1) {
        const line = step.createDiv({ cls: "learnkit-coach-step-line learnkit-coach-step-line" });
        if (idx < this._wizardStep) line.classList.add("is-done");
      }
    });

    const page = card.createDiv({ cls: "learnkit-coach-wizard-page learnkit-coach-wizard-page" });
    this._wizardPageEl = page;
    if (!isEditingContent) {
      if (this._wizardSlide === "next") page.classList.add("is-enter-next");
      if (this._wizardSlide === "back") page.classList.add("is-enter-back");
    }

    if (this._wizardStep === 0) {
      this._renderWizardScopeStep(page, options);
      return;
    }

    if (this._wizardStep === 1) {
      this._renderWizardScheduleStep(page);
      return;
    }

    this._renderWizardReviewStep(page);
  }

  private _transitionWizardPage(newStep: number, direction: "next" | "back"): void {
    const card = this._wizardCardEl;
    const stepper = this._wizardStepperEl;
    const oldPage = this._wizardPageEl;
    if (!card || !stepper || !oldPage) {
      this._wizardStep = newStep;
      this._wizardSlide = direction;
      void this._render();
      return;
    }

    this._wizardStep = newStep;

    const dots = stepper.querySelectorAll<HTMLElement>(".learnkit-coach-step-dot");
    const lines = stepper.querySelectorAll<HTMLElement>(".learnkit-coach-step-line");
    dots.forEach((dot, idx) => {
      dot.classList.toggle("is-done", idx < newStep);
      dot.classList.toggle("is-active", idx === newStep);
    });
    lines.forEach((line, idx) => {
      line.classList.toggle("is-done", idx < newStep);
    });

    const exitClass = direction === "next" ? "is-exit-next" : "is-exit-back";
    oldPage.classList.add(exitClass);

    const onExitDone = (): void => {
      oldPage.removeEventListener("animationend", onExitDone);
      oldPage.remove();

      const newPage = card.createDiv({ cls: "learnkit-coach-wizard-page learnkit-coach-wizard-page" });
      this._wizardPageEl = newPage;
      const enterClass = direction === "next" ? "is-enter-next" : "is-enter-back";
      newPage.classList.add(enterClass);

      const options = this._scopeOptions();
      if (newStep === 0) this._renderWizardScopeStep(newPage, options);
      else if (newStep === 1) this._renderWizardScheduleStep(newPage);
      else this._renderWizardReviewStep(newPage);

      this._wizardSlide = null;
    };

    oldPage.addEventListener("animationend", onExitDone);
  }

  private _renderWizardScopeStep(card: HTMLElement, options: ScopeOption[]): void {
    const isEditingContent = !!this._wizardEditingPlanId;
    const planName = this._planName || this._tx("ui.view.coach.wizard.thisPlan", "this plan");
    card.createEl("h3", {
      text: isEditingContent
        ? this._tx("ui.view.coach.wizard.scope.editTitle", "Edit what you are studying for {plan}", { plan: planName })
        : this._tx("ui.view.coach.wizard.scope.title", "Select what you are studying"),
    });
    card.createEl("p", {
      cls: "learnkit-coach-step-copy learnkit-coach-step-copy",
      text: isEditingContent
        ? this._tx("ui.view.coach.wizard.scope.editBody", "Edit the content in your study plan by adding or removing notes, folders, tags, or properties.")
        : this._tx("ui.view.coach.wizard.scope.body", "Choose the content to include in your study plan, such as the notes or folders you need to revise."),
    });

    card.createDiv({ cls: "learnkit-coach-field-label learnkit-coach-field-label", text: this._tx("ui.view.coach.wizard.scope.planName", "Plan name") });
    const nameInput = card.createEl("input", {
      cls: "input h-9",
      attr: { type: "text", placeholder: this._tx("ui.view.coach.wizard.scope.planNamePlaceholder", "Biology finals") },
    });
    nameInput.value = this._planName;
    nameInput.addEventListener("input", () => {
      this._planName = String(nameInput.value || "").trim();
    });

    card.createDiv({
      cls: "learnkit-coach-field-label learnkit-coach-field-label learnkit-coach-field-label-gap learnkit-coach-field-label-gap",
      text: this._tx("ui.view.coach.wizard.scope.contentScope", "Content scope"),
    });
    const searchWrap = card.createDiv({ cls: "learnkit-coach-search-wrap learnkit-coach-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "learnkit-coach-search-icon learnkit-coach-search-icon" });
    setIcon(searchIcon, "search");
    const search = searchWrap.createEl("input", {
      cls: "input h-9",
      attr: {
        type: "search",
        placeholder: this._tx("ui.view.coach.wizard.scope.searchPlaceholder", "Search notes, folders, tags, or properties..."),
      },
    });
    search.value = this._searchQuery;
    const popover = searchWrap.createDiv({ cls: "learnkit-coach-scope-popover learnkit-coach-scope-popover dropdown-menu hidden" });
    const list = popover.createDiv({ cls: "learnkit-coach-scope-list learnkit-coach-scope-list min-w-56 rounded-md border border-border bg-popover text-popover-foreground shadow-lg p-1 learnkit-pointer-auto learnkit-pointer-auto learnkit-header-menu-panel learnkit-header-menu-panel" });
    list.setAttr("role", "menu");
    list.setAttr("aria-label", this._tx("ui.view.coach.wizard.scope.matches", "Content matches"));

    const chipsWrap = card.createDiv({ cls: "learnkit-coach-selected-wrap learnkit-coach-selected-wrap" });
    const selectedTitle = chipsWrap.createDiv({
      cls: "learnkit-coach-selected-title learnkit-coach-selected-title",
      text: this._tx("ui.view.coach.wizard.scope.studyContent", "Study content ({count})", { count: this._selectedScopeIds.size }),
    });
    const chips = chipsWrap.createDiv({ cls: "learnkit-coach-selected-chips learnkit-coach-selected-chips" });
    const actionsGrid = chipsWrap.createDiv({ cls: "learnkit-coach-scope-actions-grid learnkit-coach-scope-actions-grid" });
    const presetWrap = actionsGrid.createDiv({ cls: "learnkit-coach-scope-action learnkit-coach-scope-action" });
    const presetBtn = presetWrap.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2 learnkit-scope-preset-btn learnkit-scope-preset-btn",
      attr: {
        type: "button",
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
        "aria-label": this._tx("ui.view.coach.wizard.scope.savedPresets", "Saved presets"),
      },
    });
    const presetBtnIcon = presetBtn.createSpan({ cls: "inline-flex items-center justify-center" });
    setIcon(presetBtnIcon, "bookmark");
    const presetBtnLabel = presetBtn.createSpan({ cls: "", text: this._tx("ui.view.coach.wizard.scope.savedPresets", "Saved presets") });
    const presetPopover = presetWrap.createDiv({ cls: "learnkit-scope-preset-popover learnkit-scope-preset-popover dropdown-menu hidden" });
    const presetList = presetPopover.createDiv({
      cls: "learnkit-coach-scope-list learnkit-coach-scope-list min-w-56 rounded-md border border-border bg-popover text-popover-foreground shadow-lg p-1 learnkit-pointer-auto learnkit-pointer-auto learnkit-header-menu-panel learnkit-header-menu-panel",
    });
    presetList.setAttr("role", "listbox");
    presetList.setAttr("aria-label", this._tx("ui.view.coach.wizard.scope.savedPresets", "Saved presets"));
    let presetOutsideAttached = false;

    const closePresetPopover = (): void => {
      presetPopover.classList.add("hidden");
      presetBtn.setAttr("aria-expanded", "false");
      if (presetOutsideAttached) {
        activeDocument.removeEventListener("pointerdown", handlePresetOutsidePointerDown, true);
        presetOutsideAttached = false;
      }
    };

    const openPresetPopover = (): void => {
      presetPopover.classList.remove("hidden");
      presetBtn.setAttr("aria-expanded", "true");
      if (!presetOutsideAttached) {
        activeDocument.addEventListener("pointerdown", handlePresetOutsidePointerDown, true);
        presetOutsideAttached = true;
      }
    };

    const handlePresetOutsidePointerDown = (evt: PointerEvent): void => {
      const target = evt.target;
      if (target instanceof Node && presetWrap.contains(target)) return;
      closePresetPopover();
    };

    const clearWrap = actionsGrid.createDiv({ cls: "learnkit-coach-scope-action learnkit-coach-scope-action hidden" });
    const clearBtn = clearWrap.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2 learnkit-scope-clear-btn learnkit-scope-clear-btn",
      attr: {
        type: "button",
        "aria-label": this._tx("ui.view.coach.wizard.scope.clearSelection", "Clear selection"),
      },
    });
    const clearBtnIcon = clearBtn.createSpan({ cls: "inline-flex items-center justify-center" });
    setIcon(clearBtnIcon, "x");
    clearBtn.createSpan({ cls: "", text: this._tx("ui.view.coach.wizard.scope.clearSelection", "Clear selection") });

    const footer = card.createDiv({ cls: "learnkit-coach-wizard-footer learnkit-coach-wizard-footer" });
    if (!isEditingContent) {
      const cancel = footer.createEl("button", {
        cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2",
        attr: {
          "aria-label": this._tx("ui.common.cancel", "Cancel"),
          "data-tooltip-position": "top",
        },
      });
      cancel.type = "button";
      cancel.createSpan({ cls: "", text: this._tx("ui.common.cancel", "Cancel") });
      cancel.addEventListener("click", () => {
        this._resetWizardDraft();
        void this._render();
      });
    }

    const next = footer.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-accent learnkit-btn-accent h-9 inline-flex items-center gap-2",
      text: isEditingContent ? this._tx("ui.common.save", "Save") : this._tx("ui.common.next", "Next"),
    });
    next.type = "button";
    if (!isEditingContent) {
      const nextIcon = next.createSpan({ cls: "inline-flex items-center justify-center [&_svg]:size-3.5" });
      setIcon(nextIcon, "chevron-right");
    }
    next.disabled = !this._selectedScopeIds.size;
    next.addEventListener("click", () => {
      if (!isEditingContent) {
        this._transitionWizardPage(1, "next");
        return;
      }

      void (async () => {
        const selected = selectedScopes();
        if (!selected.length) {
          new Notice(this._tx("ui.view.coach.notice.selectScope", "Select at least one scope."));
          return;
        }
        if (!this._coachDb || !this._wizardEditingPlanId) return;

        const existingPlan = this._coachDb.listPlans().find((entry) => entry.plan_id === this._wizardEditingPlanId);
        if (!existingPlan) {
          new Notice(this._tx("ui.view.coach.notice.planMissing", "Plan no longer exists."));
          this._resetWizardDraft();
          await this._render();
          return;
        }

        await this._upsertPlan(
          selected[0],
          existingPlan.exam_date_utc,
          existingPlan.intensity,
          this._planName,
          selected,
          existingPlan.plan_id,
        );

        this._selectedPlanScopeId = existingPlan.plan_id;
        this._resetWizardDraft();
        new Notice(this._tx("ui.view.coach.notice.planUpdated", "Plan content updated."));
        await this._render();
      })();
    });

    const toggleScopeSelection = (scopeId: string): void => {
      if (this._selectedScopeIds.has(scopeId)) this._selectedScopeIds.delete(scopeId);
      else this._selectedScopeIds.add(scopeId);
      next.disabled = !this._selectedScopeIds.size;
      renderSelected();
      scopePicker.render();
    };

    const clearSelection = (): void => {
      this._selectedScopeIds.clear();
      next.disabled = true;
    };

    const selectedScopes = (): Scope[] => Array.from(this._selectedScopeIds)
      .map((id) => fromScopeId(id, this._scopeLookup))
      .filter((scope): scope is Scope => !!scope);

    const selectedScopeKey = (): string => scopeIdKeyFromIds(this._selectedScopeIds);

    const listPresets = () => (this._coachDb?.listSavedScopePresets() ?? [])
      .map(rowToSavedScopePreset)
      .filter((preset) => preset.scopes.length > 0);

    const isSelectionSaved = (): boolean => {
      if (!this._selectedScopeIds.size) return false;
      const currentKey = selectedScopeKey();
      if (!currentKey) return false;
      return listPresets().some((preset) => selectionMatchesPreset(this._selectedScopeIds, preset));
    };

    const renderPresetList = (preserveOpen = false): void => {
      const presets = listPresets();
      const selectedScopeIds = Array.from(this._selectedScopeIds);
      const hasSelection = selectedScopeIds.length > 0;
      const wasOpen = !presetPopover.classList.contains("hidden");
      const keepOpen = preserveOpen && wasOpen;
      presetList.empty();
      presetBtnLabel.setText(this._tx("ui.view.coach.wizard.scope.savedPresets", "Saved presets"));
      if (!keepOpen) closePresetPopover();

      const matchingPreset = hasSelection
        ? (presets.find((preset) => selectionMatchesPreset(selectedScopeIds, preset)) ?? null)
        : null;
      const duplicate = !!matchingPreset;

      let nameInput: HTMLInputElement | null = null;
      let addBtn: HTMLSpanElement | null = null;
      if (hasSelection && !duplicate) {
        const createRow = presetList.createDiv({
          cls: "learnkit-ss-search-wrap learnkit-ss-search-wrap learnkit-scope-preset-create learnkit-scope-preset-create",
        });
        nameInput = createRow.createEl("input", {
          cls: "learnkit-ss-search-input learnkit-ss-search-input",
          attr: {
            type: "text",
            placeholder: this._tx("ui.view.coach.wizard.scope.presetName", "Preset name"),
            "aria-label": this._tx("ui.view.coach.wizard.scope.presetName", "Preset name"),
            autocomplete: "off",
            spellcheck: "false",
          },
        });
        addBtn = createRow.createSpan({
          cls: "learnkit-scope-preset-add learnkit-scope-preset-add hidden",
          text: "+",
          attr: {
            role: "button",
            tabindex: "0",
            "aria-label": this._tx("ui.view.coach.wizard.scope.savePreset", "Save preset"),
          },
        });
      } else if (matchingPreset) {
        const status = presetList.createDiv({ cls: "learnkit-scope-preset-status learnkit-scope-preset-status" });
        status.createSpan({ text: this._tx("ui.view.coach.wizard.scope.selectionSavedAs", "Selection saved as") + " " });
        status.createEl("strong", { text: matchingPreset.name });
      }

      const saveCurrentSelection = async (): Promise<void> => {
        if (!this._coachDb || !this._selectedScopeIds.size || isSelectionSaved()) return;
        const suggestedName = this._tx("ui.view.coach.wizard.scope.presetSuggested", "Preset {index}", { index: presets.length + 1 });
        const name = String(nameInput?.value || "").trim() || suggestedName;
        const now = Date.now();
        const randomUuid = typeof window !== "undefined" ? window.crypto?.randomUUID?.() : undefined;
        const presetId = randomUuid ?? `preset-${now}-${Math.random().toString(36).slice(2, 8)}`;
        this._coachDb.upsertSavedScopePreset({
          preset_id: presetId,
          name,
          scopes_json: serializeScopes(selectedScopes()),
          created_at: now,
          updated_at: now,
        });
        await this._coachDb.persist();
        renderSelected(true);
      };

      if (nameInput && addBtn) {
        const syncAddVisibility = (): void => {
          const canAdd = String(nameInput?.value || "").trim().length > 0;
          addBtn?.classList.toggle("hidden", !canAdd);
        };
        syncAddVisibility();

        addBtn.addEventListener("click", (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
          void saveCurrentSelection();
        });
        addBtn.addEventListener("keydown", (evt) => {
          if (evt.key !== "Enter" && evt.key !== " ") return;
          evt.preventDefault();
          evt.stopPropagation();
          void saveCurrentSelection();
        });
        nameInput.addEventListener("input", () => {
          syncAddVisibility();
        });
        nameInput.addEventListener("keydown", (evt) => {
          if (evt.key !== "Enter") return;
          evt.preventDefault();
          void saveCurrentSelection();
        });
      }

      if ((hasSelection || duplicate) && presets.length) {
        presetList.createDiv({ cls: "my-1 h-px bg-border" });
      }

      if (!presets.length) return;

      for (const preset of presets) {
        const selected = selectionMatchesPreset(this._selectedScopeIds, preset);
        const row = presetList.createDiv({ cls: "learnkit-coach-scope-row learnkit-coach-scope-row" });
        row.setAttr("role", "option");
        row.setAttr("aria-selected", selected ? "true" : "false");
        const applyBtn = row.createEl("button", {
          cls: "learnkit-scope-preset-apply learnkit-scope-preset-apply",
        });
        applyBtn.type = "button";
        if (selected) {
          row.classList.add("is-selected");
          applyBtn.classList.add("is-selected");
        }
        const itemText = applyBtn.createSpan({ cls: "learnkit-scope-preset-item-text learnkit-scope-preset-item-text" });
        itemText.createSpan({
          cls: "learnkit-coach-scope-item-label learnkit-coach-scope-item-label",
          text: this._tx("ui.view.coach.wizard.scope.presetWithCount", "{name} ({count})", {
            name: preset.name,
            count: preset.scopes.length,
          }),
        });
        applyBtn.addEventListener("click", () => {
          this._selectedScopeIds.clear();
          for (const scope of preset.scopes) {
            const id = toScopeId(scope);
            this._pinnedScopes.set(id, scope);
            this._selectedScopeIds.add(id);
          }
          next.disabled = !this._selectedScopeIds.size;
          closePresetPopover();
          renderSelected();
          scopePicker.render();
        });

        const deleteBtn = row.createSpan({
          cls: "learnkit-scope-preset-remove learnkit-scope-preset-remove",
          attr: { "aria-label": this._tx("ui.view.coach.wizard.scope.deletePreset", "Delete {name}", { name: preset.name }) },
        });
        setIcon(deleteBtn, "x");
        deleteBtn.setAttr("role", "button");
        deleteBtn.setAttr("tabindex", "0");
        const deletePreset = () => {
          void (async () => {
            if (!this._coachDb) return;
            this._coachDb.deleteSavedScopePreset(preset.id);
            await this._coachDb.persist();
            renderSelected(true);
          })();
        };
        deleteBtn.addEventListener("click", (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
          deletePreset();
        });
        deleteBtn.addEventListener("keydown", (evt) => {
          if (evt.key !== "Enter" && evt.key !== " ") return;
          evt.preventDefault();
          evt.stopPropagation();
          deletePreset();
        });
      }

      if (keepOpen) openPresetPopover();
    };

    const syncScopeActionState = (): void => {
      const presets = listPresets();
      const hasSelection = this._selectedScopeIds.size > 0;
      const canOpen = hasSelection || presets.length > 0;
      clearWrap.classList.toggle("hidden", !hasSelection);
      presetBtn.disabled = !canOpen;
      if (!canOpen) presetBtn.setAttr("aria-label", this._tx("ui.view.coach.wizard.scope.selectToSavePreset", "Select content to save a preset"));
      else if (!presets.length) presetBtn.setAttr("aria-label", this._tx("ui.view.coach.wizard.scope.savePreset", "Save preset"));
      else presetBtn.setAttr("aria-label", this._tx("ui.view.coach.wizard.scope.savedPresets", "Saved presets"));

      if (!canOpen) closePresetPopover();
    };

    const syncSaveButtonState = (): void => {
      // Legacy helper name retained; this now only keeps preset CTA state in sync.
      syncScopeActionState();
    };

    presetBtn.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      if (presetBtn.disabled) return;
      const isOpen = !presetPopover.classList.contains("hidden");
      if (isOpen) closePresetPopover();
      else openPresetPopover();
    });

    presetPopover.addEventListener("click", (evt) => {
      evt.stopPropagation();
    });

    clearBtn.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      clearSelection();
      renderSelected();
      scopePicker.render();
    });

    const renderSelected = (preservePresetPopover = false): void => {
      selectedTitle.setText(this._tx("ui.view.coach.wizard.scope.selected", "Selected ({count})", { count: this._selectedScopeIds.size }));
      chips.empty();
      if (!this._selectedScopeIds.size) {
        chips.createDiv({ cls: "text-muted-foreground", text: this._tx("ui.view.coach.wizard.scope.noneSelected", "No content selected yet.") });
      } else {
        for (const scopeId of this._selectedScopeIds) {
          const option = options.find((entry) => toScopeId(entry.scope) === scopeId);
          if (!option) continue;
          const chip = chips.createDiv({ cls: "learnkit-coach-chip learnkit-coach-chip" });
          if (option.scope.type === "folder") {
            const folderPath = String(option.scope.key || option.scope.name || "").trim();
            const count = this._allFiles().filter((file) => file.path.startsWith(`${folderPath}/`)).length;
            chip.createSpan({
              text: this._tx("ui.view.coach.scope.folder", "Folder: {folder} ({count})", {
                folder: formatFolderChipLabel(folderPath),
                count,
              }),
            });
          } else {
            chip.createSpan({ text: option.label });
          }
          const remove = chip.createEl("button", { cls: "learnkit-coach-chip-remove learnkit-coach-chip-remove" });
          remove.type = "button";
          remove.setAttr("aria-label", this._tx("ui.common.remove", "Remove"));
          setIcon(remove, "x");
          remove.addEventListener("click", (evt) => {
            evt.stopPropagation();
            this._selectedScopeIds.delete(scopeId);
            next.disabled = !this._selectedScopeIds.size;
            renderSelected();
            scopePicker.render();
          });
        }
      }
      renderPresetList(preservePresetPopover);
      syncSaveButtonState();
    };

    const scopePicker = mountSearchPopoverList({
      searchInput: search,
      popoverEl: popover,
      listEl: list,
      getQuery: () => this._searchQuery,
      setQuery: (query) => {
        this._searchQuery = query;
      },
      getOptions: (): SearchPopoverOption[] => options.map((option) => {
        const scopeId = toScopeId(option.scope);
        const propertyParts = option.scope.type === "property" ? String(option.scope.name || "").split(":") : [];
        const propertyKey = propertyParts.length ? propertyParts[0]?.trim() : undefined;
        const propertyValue = propertyParts.length > 1 ? propertyParts.slice(1).join(":").trim() : undefined;
        return {
          id: scopeId,
          label: option.label,
          selected: this._selectedScopeIds.has(scopeId),
          type: option.scope.type === "vault" || option.scope.type === "folder" || option.scope.type === "note" || option.scope.type === "tag" || option.scope.type === "property"
            ? option.scope.type
            : undefined,
          propertyKey,
          propertyValue,
          searchTexts: [option.scope.name, option.scope.key],
        };
      }),
      onToggle: toggleScopeSelection,
      emptyTextWhenQuery: this._tx("ui.view.coach.wizard.scope.noMatch", "No matching notes, folders, tags, or properties."),
      emptyTextWhenIdle: this._tx("ui.view.coach.wizard.scope.searchHint", "Type to search notes, folders, tags, or properties."),
      typeFilters: [
        { type: "folder", label: this._tx("ui.view.coach.wizard.scope.filters.folders", "Folders") },
        { type: "note", label: this._tx("ui.view.coach.wizard.scope.filters.notes", "Notes") },
        { type: "tag", label: this._tx("ui.view.coach.wizard.scope.filters.tags", "Tags") },
        { type: "property", label: this._tx("ui.view.coach.wizard.scope.filters.properties", "Properties") },
      ],
      filtersLabel: this._tx("ui.common.filters", "Filters"),
      propertiesLabel: this._tx("ui.common.properties", "Properties"),
      formatSearchPlaceholder: (terms) => {
        const scopedTerms = terms.filter((term) => String(term || "").trim().length > 0);
        if (!scopedTerms.length || scopedTerms.length >= 3) {
          return this._tx("ui.view.coach.wizard.scope.searchShort", "Search...");
        }
        return this._tx("ui.view.coach.wizard.scope.searchFor", "Search for {terms}", {
          terms: scopedTerms.join(this._tx("ui.view.coach.wizard.scope.searchJoin", " and ")),
        });
      },
    });

    renderSelected();
    scopePicker.render();
  }

  private _renderWizardScheduleStep(card: HTMLElement): void {
    card.classList.add("learnkit-coach-wizard-page-schedule", "learnkit-coach-wizard-page-schedule");

    const intro = card.createDiv({ cls: "learnkit-coach-schedule-intro learnkit-coach-schedule-intro" });
    intro.createEl("h3", { text: this._tx("ui.view.coach.wizard.schedule.title", "Set timeline and intensity") });
    intro.createEl("p", {
      cls: "learnkit-coach-step-copy learnkit-coach-step-copy",
      text: this._tx("ui.view.coach.wizard.schedule.body", "Choose your exam date and study pressure level. Targets update dynamically as your workload changes."),
    });

    const dateBlock = card.createDiv({ cls: "learnkit-coach-schedule-field learnkit-coach-schedule-field" });
    dateBlock.createDiv({ cls: "learnkit-coach-field-label learnkit-coach-field-label", text: this._tx("ui.view.coach.wizard.schedule.examDate", "Exam date") });
    const dateInput = dateBlock.createEl("input", { cls: "input h-9 learnkit-coach-date-input learnkit-coach-date-input" });
    dateInput.type = "date";
    dateInput.value = this._examDateInput;
    dateInput.addEventListener("change", () => {
      this._examDateInput = String(dateInput.value || "").trim();
    });

    const intensityBlock = card.createDiv({ cls: "learnkit-coach-schedule-intensity learnkit-coach-schedule-intensity" });
    intensityBlock.createDiv({ cls: "learnkit-coach-field-label learnkit-coach-field-label", text: this._tx("ui.view.coach.wizard.schedule.intensity", "Intensity") });
    const optionsWrap = intensityBlock.createDiv({ cls: "learnkit-coach-intensity-grid learnkit-coach-intensity-grid" });
    const intensityMeta: Array<{ value: CoachIntensity; title: string; desc: string; level: number }> = [
      {
        value: "relaxed",
        title: this._tx("ui.view.coach.wizard.schedule.relaxed", "Relaxed"),
        desc: this._tx("ui.view.coach.wizard.schedule.relaxedDesc", "Lighter daily load for steadier progress and lower burnout risk."),
        level: 1,
      },
      {
        value: "balanced",
        title: this._tx("ui.view.coach.wizard.schedule.balanced", "Balanced"),
        desc: this._tx("ui.view.coach.wizard.schedule.balancedDesc", "Steady default pace with strong progress and sustainable workload."),
        level: 2,
      },
      {
        value: "aggressive",
        title: this._tx("ui.view.coach.wizard.schedule.aggressive", "Aggressive"),
        desc: this._tx("ui.view.coach.wizard.schedule.aggressiveDesc", "Heavier daily load for faster gains during focused crunch periods."),
        level: 3,
      },
    ];

    for (const entry of intensityMeta) {
      const option = optionsWrap.createDiv({ cls: "learnkit-coach-intensity-option learnkit-coach-intensity-option" });
      const btn = option.createEl("button", { cls: "learnkit-coach-intensity-btn learnkit-coach-intensity-btn" });
      btn.type = "button";
      if (entry.value === this._intensity) btn.classList.add("is-active");
      const header = btn.createDiv({ cls: "learnkit-coach-intensity-header learnkit-coach-intensity-header" });
      header.createDiv({ cls: "learnkit-coach-intensity-title learnkit-coach-intensity-title", text: entry.title });
      const level = header.createDiv({ cls: "learnkit-coach-intensity-level learnkit-coach-intensity-level", attr: { "aria-hidden": "true" } });
      for (let i = 0; i < entry.level; i += 1) {
        const star = level.createSpan({ cls: "learnkit-coach-intensity-star learnkit-coach-intensity-star" });
        setIcon(star, "star");
      }
      option.createDiv({ cls: "learnkit-coach-intensity-desc learnkit-coach-intensity-desc", text: entry.desc });
      btn.addEventListener("click", () => {
        this._intensity = entry.value;
        optionsWrap.querySelectorAll<HTMLElement>(".learnkit-coach-intensity-btn").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
      });
    }

    const footer = card.createDiv({ cls: "learnkit-coach-wizard-footer learnkit-coach-wizard-footer" });
    const back = footer.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2",
      attr: {
        "aria-label": this._tx("ui.common.back", "Back"),
        "data-tooltip-position": "top",
      },
    });
    back.type = "button";
    const backIcon = back.createSpan({ cls: "inline-flex items-center justify-center" });
    setIcon(backIcon, "chevron-left");
    back.createSpan({ cls: "", text: this._tx("ui.common.back", "Back") });
    back.addEventListener("click", () => {
      this._transitionWizardPage(0, "back");
    });

    const next = footer.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-accent learnkit-btn-accent h-9 inline-flex items-center gap-2",
      text: this._tx("ui.common.next", "Next"),
    });
    next.type = "button";
    const nextIcon = next.createSpan({ cls: "inline-flex items-center justify-center [&_svg]:size-3.5" });
    setIcon(nextIcon, "chevron-right");
    next.addEventListener("click", () => {
      if (!this._examDateInput) {
        new Notice(this._tx("ui.view.coach.notice.selectExamDate", "Select an exam date."));
        return;
      }
      this._transitionWizardPage(2, "next");
    });
  }

  private _renderWizardReviewStep(card: HTMLElement): void {
    card.classList.add("learnkit-coach-wizard-page-review", "learnkit-coach-wizard-page-review");

    const selectedScopes = Array.from(this._selectedScopeIds)
      .map((id) => fromScopeId(id, this._scopeLookup))
      .filter((scope): scope is Scope => !!scope);

    const intro = card.createDiv({ cls: "learnkit-coach-review-intro learnkit-coach-review-intro" });
    intro.createEl("h3", { text: this._tx("ui.view.coach.wizard.review.title", "Review and start plan") });
    intro.createEl("p", {
      cls: "learnkit-coach-step-copy learnkit-coach-step-copy",
      text: this._tx("ui.view.coach.wizard.review.body", "Targets will update dynamically each day to track readiness and keep studying within your chosen scope."),
    });

    const rawDate = String(this._examDateInput || "").trim();
    const examDateUtc = startOfDayUtc(new Date(`${rawDate}T00:00:00.000Z`).getTime());
    const now = Date.now();
    const daysLeft = Number.isFinite(examDateUtc) ? daysLeftToExam(examDateUtc, now) : 1;
    const stats = this._computeAggregateStats(selectedScopes, now);
    const dailyFlash = Math.max(0, Math.ceil(((stats.dueCards + stats.newCards) / daysLeft) * intensityMultiplier(this._intensity)));
    const dailyNote = Math.max(0, Math.ceil((stats.dueNotes / daysLeft) * intensityMultiplier(this._intensity)));

    const details = card.createDiv({ cls: "learnkit-coach-review-details learnkit-coach-review-details" });
    details.createDiv({ cls: "learnkit-coach-field-label learnkit-coach-field-label", text: this._tx("ui.view.coach.wizard.review.planDetails", "Plan details") });
    const detailRows = details.createDiv({ cls: "learnkit-coach-review-details-rows learnkit-coach-review-details-rows" });
    const addDetail = (label: string, value: string): void => {
      const row = detailRows.createDiv({ cls: "learnkit-coach-review-detail-row learnkit-coach-review-detail-row" });
      row.createSpan({ cls: "learnkit-coach-review-detail-label learnkit-coach-review-detail-label", text: label });
      row.createSpan({ cls: "learnkit-coach-review-detail-value learnkit-coach-review-detail-value", text: value });
    };
    if (this._planName) addDetail(this._tx("ui.view.coach.wizard.review.planName", "Plan Name"), this._planName);
    addDetail(
      this._tx("ui.view.coach.wizard.review.date", "Date"),
      formatShortDate(examDateUtc, this.plugin.settings?.general?.interfaceLanguage),
    );
    const intensityLabel = intensityLabelToken(this._intensity);
    addDetail(
      this._tx("ui.view.coach.wizard.review.intensity", "Intensity"),
      this._tx(intensityLabel.token, intensityLabel.fallback),
    );
    addDetail(
      this._tx("ui.view.coach.wizard.review.workload", "Workload"),
      this._tx("ui.view.coach.wizard.review.workloadValue", "{flash} flashcards + {notes} notes per day", { flash: dailyFlash, notes: dailyNote }),
    );

    const content = card.createDiv({ cls: "learnkit-coach-review-content learnkit-coach-review-content" });
    content.createDiv({ cls: "learnkit-coach-field-label learnkit-coach-field-label", text: this._tx("ui.view.coach.wizard.review.content", "Content") });
    const chips = content.createDiv({ cls: "learnkit-coach-selected-chips learnkit-coach-selected-chips learnkit-coach-review-chips learnkit-coach-review-chips" });

    const scopeChipLabel = (scope: Scope): string => {
      if (scope.type === "folder") {
        const folderPath = String(scope.key || scope.name || "").trim();
        const count = this._allFiles().filter((file) => file.path.startsWith(`${folderPath}/`)).length;
        return this._tx("ui.view.coach.scope.folder", "Folder: {folder} ({count})", { folder: formatFolderChipLabel(folderPath), count });
      }
      if (scope.type === "note") return this._tx("ui.view.coach.scope.note", "Note: {name}", { name: scope.name });
      if (scope.type === "tag") return this._tx("ui.view.coach.scope.tag", "Tag: #{name}", { name: scope.key });
      if (scope.type === "property") return this._tx("ui.view.coach.scope.property", "Property: {name}", { name: scope.name });
      if (scope.type === "group") return this._tx("ui.view.coach.scope.group", "Group: {name}", { name: scope.name });
      if (scope.type === "vault") {
        return this._tx("ui.view.coach.scope.vault", "Vault: {name} ({count})", {
          name: this.app.vault.getName(),
          count: this._allFiles().length,
        });
      }
      return String((scope as { name?: string }).name || this._tx("ui.view.coach.scope.default", "Scope"));
    };

    if (!selectedScopes.length) {
      chips.createDiv({ cls: "text-muted-foreground", text: this._tx("ui.view.coach.wizard.scope.noneSelected", "No content selected yet.") });
    } else {
      for (const scope of selectedScopes.slice(0, 12)) {
        const chip = chips.createDiv({ cls: "learnkit-coach-chip learnkit-coach-chip" });
        chip.createSpan({ text: scopeChipLabel(scope) });
      }
    }

    const footer = card.createDiv({ cls: "learnkit-coach-wizard-footer learnkit-coach-wizard-footer" });
    const back = footer.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2",
      attr: {
        "aria-label": this._tx("ui.common.back", "Back"),
        "data-tooltip-position": "top",
      },
    });
    back.type = "button";
    const backIcon = back.createSpan({ cls: "inline-flex items-center justify-center" });
    setIcon(backIcon, "chevron-left");
    back.createSpan({ cls: "", text: this._tx("ui.common.back", "Back") });
    back.addEventListener("click", () => {
      this._transitionWizardPage(1, "back");
    });

    const start = footer.createEl("button", {
      cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-accent learnkit-btn-accent h-9 inline-flex items-center gap-2",
      text: this._tx("ui.view.coach.wizard.review.startPlan", "Start plan"),
    });
    start.type = "button";
    start.addEventListener("click", () => {
      void (async () => {
        if (!selectedScopes.length) {
          new Notice(this._tx("ui.view.coach.notice.selectScope", "Select at least one scope."));
          return;
        }
        if (!Number.isFinite(examDateUtc)) {
          new Notice(this._tx("ui.view.coach.notice.invalidExamDate", "Invalid exam date."));
          return;
        }

        const existingPlans = this._coachDb?.listPlans() ?? [];
        const primaryScope = selectedScopes[0];
        if (existingPlans.length >= MAX_COACH_PLANS) {
          new Notice(this._tx("ui.view.coach.notice.maxPlans", "You can have up to {count} plans. Delete one to add another.", { count: MAX_COACH_PLANS }));
          return;
        }

        await this._upsertPlan(primaryScope, examDateUtc, this._intensity, this._planName, selectedScopes);
        this._resetWizardDraft();
        new Notice(this._tx("ui.view.coach.notice.saved", "Exam plan saved."));
        await this._render();
      })();
    });
  }

  private _buildReadinessTimeline(plan: CoachPlanRow, scope: Scope, now: number): {
    points: ExamReadinessPoint[];
    todayIndex: number;
    startLabel: string;
    endLabel: string;
    totalDays: number;
  } {
    const empty = { points: [], todayIndex: 0, startLabel: "", endLabel: "", totalDays: 0 };
    if (!this._coachDb) return empty;

    const todayUtc = startOfDayUtc(now);
    const planStartUtc = startOfDayUtc(plan.updated_at);
    const examUtc = startOfDayUtc(plan.exam_date_utc);

    const startUtc = Math.min(planStartUtc, todayUtc);
    const endUtc = Math.max(examUtc, todayUtc);
    const totalDays = Math.max(1, Math.round((endUtc - startUtc) / MS_DAY));
    const todayIndex = Math.max(0, Math.round((todayUtc - startUtc) / MS_DAY));
    const dailyTarget = Math.max(1, plan.daily_flashcard_target + plan.daily_note_target);

    const fmt = (ms: number) =>
      new Date(ms).toLocaleDateString(interfaceLocaleToIntl(this.plugin.settings?.general?.interfaceLanguage), {
        month: "short",
        day: "numeric",
      });
    const startLabel = fmt(startUtc);
    const endLabel = fmt(endUtc);

    // Compute current aggregate retention from FSRS card states
    const states = this.plugin.store.data.states || {};
    const scopeCards = this._cardsInScope(scope);
    const schedulingCfg = this.plugin.settings?.scheduling;
    const requestRetention = Math.max(0.8, Math.min(0.97, Number(schedulingCfg?.requestRetention) || 0.9));
    const fsrsParams = generatorParameters({ request_retention: requestRetention });

    const computeRetention = (atMs: number): number => {
      let sum = 0;
      let count = 0;
      for (const sc of scopeCards) {
        const st = states[sc.id];
        if (!st) continue;
        if (st.stage === "new" || st.stage === "suspended") continue;
        const stability = Number(st.stabilityDays ?? 0);
        const lastReviewed = Number(st.lastReviewed ?? 0);
        if (stability <= 0 || lastReviewed <= 0) continue;
        const elapsed = Math.max(0, (atMs - lastReviewed) / MS_DAY);
        sum += forgetting_curve(fsrsParams.w, elapsed, stability);
        count += 1;
      }
      return count > 0 ? sum / count : requestRetention;
    };

    // Compute card coverage at a point in time for readiness scoring
    const totalScopeCards = Math.max(1, scopeCards.length);
    const newCardCount = scopeCards.filter((c) => {
      const st = states[c.id];
      return !st || st.stage === "new";
    }).length;

    // Build past points
    const points: ExamReadinessPoint[] = [];
    let cumulativeActual = 0;

    for (let i = 0; i <= todayIndex; i++) {
      const dayUtc = startUtc + i * MS_DAY;
      const progress = this._coachDb.getProgress(dayUtc, plan.scope_type, plan.scope_key);
      cumulativeActual += progress.flashcard + progress.note;

      // Readiness = studied-card mastery + time-feasibility for the rest,
      // matching the health model so the chart is consistent with the bars.
      const retention = computeRetention(dayUtc);
      const daysRemaining = Math.max(1, totalDays - i);
      const studiedFrac = clamp01((totalScopeCards - newCardCount + Math.min(cumulativeActual, newCardCount)) / totalScopeCards);
      const unstudiedFrac = 1 - studiedFrac;
      const capacity = daysRemaining * dailyTarget;
      const feasibility = clamp01(capacity / Math.max(1, totalScopeCards * unstudiedFrac));
      const les = Math.round(clamp01(studiedFrac * retention + unstudiedFrac * feasibility * 0.75) * 100);

      points.push({
        dayIndex: i,
        label: fmt(dayUtc),
        readiness: les,
        projected: i === todayIndex ? les : null,
      });
    }

    // Project future points using FSRS memory model + plan targets
    // As user studies, cards move from unstudied → studied, shifting the\n    // blend toward mastery.  Retention models FSRS decay + review recovery.
    const avgStability = (() => {
      let sum = 0, count = 0;
      for (const sc of scopeCards) {
        const st = states[sc.id];
        if (!st || st.stage === "new" || st.stage === "suspended") continue;
        const s = Number(st.stabilityDays ?? 0);
        if (s > 0) { sum += s; count += 1; }
      }
      return count > 0 ? sum / count : 7;
    })();

    for (let i = todayIndex + 1; i <= totalDays; i++) {
      const dayUtc = startUtc + i * MS_DAY;
      const daysFromToday = i - todayIndex;
      const daysRemaining = Math.max(1, totalDays - i);

      // Model FSRS decay + review recovery for retention projection
      const decayedRetention = forgetting_curve(fsrsParams.w, daysFromToday, avgStability);
      const reviewCoverage = clamp01(daysFromToday * dailyTarget / Math.max(1, scopeCards.length));
      const projectedRetention = decayedRetention * (1 - reviewCoverage) + requestRetention * reviewCoverage;

      // Projected coverage: assume user studies dailyTarget items per day
      const projectedStudied = cumulativeActual + daysFromToday * dailyTarget;
      const projectedStudiedFrac = clamp01((totalScopeCards - newCardCount + Math.min(projectedStudied, newCardCount)) / totalScopeCards);
      const projectedUnstudiedFrac = 1 - projectedStudiedFrac;
      const projectedCapacity = daysRemaining * dailyTarget;
      const projectedFeasibility = clamp01(projectedCapacity / Math.max(1, totalScopeCards * projectedUnstudiedFrac));

      const les = Math.round(clamp01(
        projectedStudiedFrac * projectedRetention + projectedUnstudiedFrac * projectedFeasibility * 0.75,
      ) * 100);

      points.push({
        dayIndex: i,
        label: fmt(dayUtc),
        readiness: null,
        projected: les,
      });
    }

    return { points, todayIndex, startLabel, endLabel, totalDays };
  }

  private _mountHealthPanel(
    host: HTMLElement,
    health: { flash: HealthStatus; note: HealthStatus; exam: HealthStatus },
  ): void {
    try {
      this._chartsRoot?.unmount();
    } catch {
      // no-op
    }

    this._chartsRoot = createRoot(host);
    this._chartsRoot.render(
      React.createElement(CoachHealthPanel, {
        tx: this._tx.bind(this),
        flash: { score: health.flash.score, label: health.flash.label },
        note: { score: health.note.score, label: health.note.label },
        exam: { score: health.exam.score, label: health.exam.label },
      }),
    );
  }

  private _mountReadinessChart(
    host: HTMLElement,
    readiness: ExamReadinessPoint[],
    todayIndex: number,
    startLabel: string,
    endLabel: string,
    totalDays: number,
  ): void {
    try {
      this._readinessRoot?.unmount();
    } catch {
      // no-op
    }

    this._readinessRoot = createRoot(host);
    this._readinessRoot.render(
      React.createElement(CoachReadinessPanel, {
        tx: this._tx.bind(this),
        readiness,
        todayIndex,
        startLabel,
        endLabel,
        totalDays,
      }),
    );
  }

  private _renderScopeCard(host: HTMLElement, plan: CoachPlanRow, now: number): void {
    if (!this._coachDb) return;

    const scope = this._scopeFromParts(plan.scope_type, plan.scope_key, plan.scope_name);
    const dayUtc = startOfDayUtc(now);
    const progress = this._coachDb.getProgress(dayUtc, plan.scope_type, plan.scope_key);
    const dailyFlashTarget = Math.max(0, plan.daily_flashcard_target);
    const dailyNoteTarget = Math.max(0, plan.daily_note_target);
    const totalTarget = Math.max(1, dailyFlashTarget + dailyNoteTarget);
    const donePct = Math.round(clamp01((progress.flashcard + progress.note) / totalTarget) * 100);

    const card = host.createDiv({ cls: "card learnkit-coach-plan-card learnkit-coach-plan-card" });

    const titleSection = card.createDiv({ cls: "learnkit-coach-plan-section learnkit-coach-plan-section learnkit-coach-plan-section-title learnkit-coach-plan-section-title" });
    const header = titleSection.createDiv({ cls: "learnkit-coach-progress-header learnkit-coach-progress-header" });
    const headerLeft = header.createDiv();
    const headingRow = headerLeft.createDiv({ cls: "learnkit-coach-health-heading-row learnkit-coach-health-heading-row" });
    const heroTitle = formatScopePlanTitle(plan.plan_name || plan.scope_name || scope.name);
    headingRow.createDiv({ cls: "learnkit-coach-health-title learnkit-coach-health-title", text: heroTitle.title });
    const planScopes = this._scopesForPlan(plan);
    const latestProgressDayUtc = this._coachDb.latestProgressDayUtc(plan.scope_type, plan.scope_key);
    const latestCardReviewAt = this._latestCardReviewAtMs(planScopes);
    const latestProgressApproxMs = latestProgressDayUtc > 0 ? latestProgressDayUtc + (12 * 60 * 60 * 1000) : 0;
    const latestSessionMs = Math.max(latestCardReviewAt, latestProgressApproxMs);
    const lastSessionLabel = latestSessionMs > 0
      ? this._tx("ui.view.coach.plan.lastSession", "Last session: {value}", { value: formatTimeAgo(latestSessionMs, this._tx.bind(this)) })
      : this._tx("ui.view.coach.plan.lastSessionNotStarted", "Last session: Not started");
    headerLeft.createDiv({ cls: "learnkit-coach-step-copy learnkit-coach-step-copy", text: lastSessionLabel });

    const targetSection = card.createDiv({ cls: "learnkit-coach-plan-section learnkit-coach-plan-section learnkit-coach-plan-section-target learnkit-coach-plan-section-target" });

    // Daily progress bar
    const progressSection = targetSection.createDiv({ cls: "learnkit-coach-daily-progress learnkit-coach-daily-progress" });
    const progressMeta = progressSection.createDiv({ cls: "learnkit-coach-daily-progress-meta learnkit-coach-daily-progress-meta" });
    progressMeta.createSpan({
      cls: "learnkit-coach-daily-progress-label learnkit-coach-daily-progress-label",
      text: this._tx("ui.view.coach.plan.dailyTargetPct", "{pct}% of today's target", { pct: donePct }),
    });
    const doneCount = progress.flashcard + progress.note;
    progressMeta.createSpan({
      cls: "learnkit-coach-daily-progress-count learnkit-coach-daily-progress-count",
      text: this._tx("ui.view.coach.plan.dailyCount", "{done} / {total}", { done: doneCount, total: totalTarget }),
    });
    const progressTrack = progressSection.createDiv({ cls: "learnkit-coach-daily-progress-track learnkit-coach-daily-progress-track" });
    const progressFill = progressTrack.createDiv({ cls: "learnkit-coach-daily-progress-fill learnkit-coach-daily-progress-fill" });
    setCssProps(progressFill, "--learnkit-daily-progress-width", `${Math.min(100, donePct)}%`);
    if (donePct >= 100) progressFill.classList.add("is-complete");

    // Remaining today line
    const remainingFlash = Math.max(0, dailyFlashTarget - progress.flashcard);
    const remainingNotes = Math.max(0, dailyNoteTarget - progress.note);
    const remainingParts: string[] = [];
    if (remainingFlash > 0) {
      remainingParts.push(
        this._tx("ui.view.coach.plan.remainingFlashcards", "{count} flashcard{suffix}", {
          count: remainingFlash,
          suffix: this._pluralSuffix(remainingFlash),
        }),
      );
    }
    if (remainingNotes > 0) {
      remainingParts.push(
        this._tx("ui.view.coach.plan.remainingNotes", "{count} note{suffix}", {
          count: remainingNotes,
          suffix: this._pluralSuffix(remainingNotes),
        }),
      );
    }
    const remainingLine = targetSection.createDiv({ cls: "learnkit-coach-remaining-line learnkit-coach-remaining-line" });
    if (remainingParts.length) {
      remainingLine.createSpan({
        text: this._tx("ui.view.coach.plan.remaining", "{parts} remaining", { parts: remainingParts.join(" + ") }),
      });
    } else {
      const doneWrap = remainingLine.createSpan({ cls: "inline-flex items-center gap-1" });
      doneWrap.createSpan({ text: this._tx("ui.view.coach.plan.allDone", "All done for today") });
      const doneIcon = doneWrap.createSpan({
        cls: "inline-flex items-center justify-center [&_svg]:size-4",
        attr: { "aria-hidden": "true" },
      });
      setIcon(doneIcon, "circle-check");
    }

    const actionsSection = card.createDiv({ cls: "learnkit-coach-plan-section learnkit-coach-plan-section learnkit-coach-plan-section-actions learnkit-coach-plan-section-actions" });
    const actions = actionsSection.createDiv({ cls: "learnkit-coach-actions learnkit-coach-actions" });
    const isFlashDone = remainingFlash <= 0;
    const isNotesDone = remainingNotes <= 0;
    const extraFlashTarget = Math.max(1, dailyFlashTarget || 10);
    const extraNotesTarget = Math.max(1, dailyNoteTarget || 10);

    const buildActionButton = (label: string, icon: string): HTMLButtonElement => {
      const btn = actions.createEl("button", {
        cls: "learnkit-btn-toolbar learnkit-btn-toolbar learnkit-btn-filter learnkit-btn-filter h-7 px-3 text-sm inline-flex items-center gap-2",
      });
      btn.type = "button";
      btn.createSpan({
        cls: "inline-flex items-center justify-center [&_svg]:size-4",
      });
      const iconHost = btn.lastElementChild as HTMLElement | null;
      if (iconHost) setIcon(iconHost, icon);
      btn.createSpan({ cls: "", text: label });
      return btn;
    };

    const bindPrimaryAction = (btn: HTMLButtonElement, run: () => void): void => {
      let handledPointerDown = false;

      btn.addEventListener("pointerdown", (evt: PointerEvent) => {
        if (evt.button !== 0) return;
        handledPointerDown = true;
        evt.preventDefault();
        run();
      });

      btn.addEventListener("click", () => {
        if (handledPointerDown) {
          handledPointerDown = false;
          return;
        }
        run();
      });
    };

    const studyBtn = buildActionButton(
      isFlashDone
        ? this._tx("ui.view.coach.plan.actions.studyExtraFlashcards", "Study extra flashcards")
        : this._tx("ui.view.coach.plan.actions.studyFlashcards", "Study flashcards"),
      "star",
    );
    bindPrimaryAction(studyBtn, () => {
      // Study the whole plan, not just its first selected topic (#225).
      void this.plugin.openReviewerScopeWithOptions(scope, {
        ignoreDailyReviewLimit: true,
        ignoreDailyNewLimit: true,
        dueOnly: false,
        includeNotDue: true,
        targetCount: isFlashDone ? extraFlashTarget : remainingFlash,
        practiceMode: isFlashDone,
        trackCoachProgress: !isFlashDone,
        scopes: planScopes,
      }, this.leaf);
    });

    const notesBtn = buildActionButton(
      isNotesDone
        ? this._tx("ui.view.coach.plan.actions.reviewExtraNotes", "Review extra notes")
        : this._tx("ui.view.coach.plan.actions.reviewNotes", "Review notes"),
      "notebook-text",
    );
    bindPrimaryAction(notesBtn, () => {
      void this.plugin.openNoteReviewScopeWithOptions(scope, {
        targetCount: isNotesDone ? extraNotesTarget : remainingNotes,
        includeNotDue: true,
        noScheduling: isNotesDone,
        trackCoachProgress: !isNotesDone,
        scopes: planScopes,
      }, this.leaf);
    });

    const testBtn = buildActionButton(this._tx("ui.view.coach.plan.actions.generateTest", "Generate practice test"), "clipboard-check");
    bindPrimaryAction(testBtn, () => {
      void this.plugin.openExamGeneratorScopes(planScopes, this.leaf);
    });

    const editBtn = buildActionButton(this._tx("ui.view.coach.plan.actions.editScope", "Edit scope"), "pencil");
    bindPrimaryAction(editBtn, () => {
      this._openEditContentWizard(plan);
      void this._render();
    });
  }

  private async _renderDashboard(shell: HTMLElement, plans: CoachPlanRow[]): Promise<void> {
    if (!this._coachDb) return;

    const now = Date.now();

    // Keep targets and status dynamic, no manual recompute button.
    for (const plan of plans) {
      const scope = this._scopeFromParts(plan.scope_type, plan.scope_key, plan.scope_name);
      const scopes = this._scopesForPlan(plan);
      await this._upsertPlan(scope, plan.exam_date_utc, plan.intensity, plan.plan_name, scopes, plan.plan_id);
    }

    const freshPlans = this._coachDb.listPlans();
    const maxPlans = MAX_COACH_PLANS;
    const shownPlans = [...freshPlans].sort((a, b) => a.exam_date_utc - b.exam_date_utc || a.scope_name.localeCompare(b.scope_name)).slice(0, maxPlans);
    shell.classList.toggle("learnkit-coach-shell--empty", shownPlans.length === 0);
    const shownIds = new Set(shownPlans.map((plan) => planScopeId(plan)));
    if (!this._selectedPlanScopeId || !shownIds.has(this._selectedPlanScopeId)) {
      this._selectedPlanScopeId = shownPlans[0] ? planScopeId(shownPlans[0]) : null;
    }

    const switcherCard = shell.createDiv({ cls: "learnkit-coach-switcher-card learnkit-coach-switcher-card" });
    const switcherGrid = switcherCard.createDiv({ cls: "learnkit-coach-switcher-grid learnkit-coach-switcher-grid" });
    const selectorCards: HTMLButtonElement[] = [];
    const firstEmptySlot = shownPlans.length < maxPlans ? shownPlans.length : -1;
    const slotPlanLabels = [
      this._tx("ui.view.coach.switcher.slot.one", "Plan One"),
      this._tx("ui.view.coach.switcher.slot.two", "Plan Two"),
      this._tx("ui.view.coach.switcher.slot.three", "Plan Three"),
      this._tx("ui.view.coach.switcher.slot.four", "Plan Four"),
    ];

    const slotLabelFor = (idx: number): string => {
      const fallback = this._tx("ui.view.coach.switcher.slot.generic", "Plan {index}", { index: idx + 1 });
      return slotPlanLabels[idx] ?? fallback;
    };

    const createSlotIndicator = (host: HTMLElement, idx: number, active: boolean, labelText?: string): HTMLElement => {
      const indicator = host.createDiv({ cls: "learnkit-coach-switcher-slot-indicator learnkit-coach-switcher-slot-indicator" });
      const indicatorMeta = indicator.createDiv({ cls: "learnkit-coach-switcher-slot-meta learnkit-coach-switcher-slot-meta" });
      const dot = indicatorMeta.createDiv({ cls: "learnkit-coach-switcher-slot-dot learnkit-coach-switcher-slot-dot" });
      if (active) dot.classList.add("is-active");
      indicatorMeta.createDiv({ cls: "learnkit-coach-switcher-slot-label learnkit-coach-switcher-slot-label", text: labelText ?? slotLabelFor(idx) });
      return indicator;
    };

    const refreshSelectedCardState = () => {
      for (const card of selectorCards) {
        const scopeId = card.dataset.scopeId || "";
        const isActive = scopeId === this._selectedPlanScopeId;
        card.setAttribute("aria-pressed", isActive ? "true" : "false");
        const dot = card.querySelector<HTMLElement>(".learnkit-coach-switcher-slot-dot");
        dot?.classList.toggle("is-active", isActive);
      }
    };

    const dashboardBody = shell.createDiv({ cls: "learnkit-coach-dashboard-body learnkit-coach-dashboard-body" });

    const renderSelectedPlanBody = () => {
      const activePlan = shownPlans.find((plan) => planScopeId(plan) === this._selectedPlanScopeId) ?? shownPlans[0] ?? null;
      refreshSelectedCardState();
      dashboardBody.empty();
      if (!activePlan) return;
      this._renderSelectedPlanBody(dashboardBody, activePlan, now);
    };

    // Keep the familiar four-slot layout, but grow it as plans are added
    // instead of rendering a dozen empty placeholders up front.
    const visibleSlots = Math.min(
      maxPlans,
      Math.max(4, shownPlans.length + (shownPlans.length < maxPlans ? 1 : 0)),
    );

    for (let idx = 0; idx < visibleSlots; idx += 1) {
      const slot = switcherGrid.createDiv({ cls: "learnkit-coach-switcher-slot learnkit-coach-switcher-slot" });
      const plan = shownPlans[idx] ?? null;

      if (plan) {
        const id = planScopeId(plan);
        const scopeMeta = formatScopePlanTitle(plan.plan_name || plan.scope_name || "Plan");
        const days = daysLeftToExam(plan.exam_date_utc, now);
        const examDate = formatShortDate(plan.exam_date_utc, this.plugin.settings?.general?.interfaceLanguage);
        const statusBadge = switcherStatusBadge(plan.status);
        slot.classList.add("is-filled");

        const planCard = slot.createEl("button", { cls: "card learnkit-coach-switcher-plan-card learnkit-coach-switcher-plan-card" });
        planCard.type = "button";
        planCard.dataset.scopeId = id;
        planCard.setAttr(
          "aria-label",
          this._tx("ui.view.coach.switcher.aria", "{title} {days} days remaining", {
            title: scopeMeta.title,
            days,
          }),
        );
        const indicator = createSlotIndicator(planCard, idx, id === this._selectedPlanScopeId, examDate);
        selectorCards.push(planCard);

        const deleteBtn = indicator.createEl("button", { cls: "learnkit-coach-switcher-delete learnkit-coach-switcher-delete" });
        deleteBtn.type = "button";
        deleteBtn.setAttr("aria-label", this._tx("ui.view.coach.switcher.deletePlanAria", "Delete plan {title}", { title: scopeMeta.title }));
        deleteBtn.createSpan({
          cls: "learnkit-coach-switcher-delete-label learnkit-coach-switcher-delete-label",
          text: this._tx("ui.view.coach.switcher.deletePlan", "Delete plan"),
        });
        setIcon(deleteBtn, "x");
        deleteBtn.addEventListener("click", (evt) => {
          evt.stopPropagation();
          void (async () => {
            this._coachDb?.deletePlan(plan.plan_id);
            await this._coachDb?.persist();
            await this._render();
          })();
        });

        const titleRow = planCard.createDiv({ cls: "learnkit-coach-switcher-plan-top learnkit-coach-switcher-plan-top" });
        titleRow.createSpan({ cls: "learnkit-coach-switcher-plan-title learnkit-coach-switcher-plan-title", text: scopeMeta.title });

        planCard.createDiv({
          cls: "learnkit-coach-switcher-plan-date learnkit-coach-switcher-plan-date",
          text: this._tx("ui.view.coach.switcher.daysRemaining", "{days} day{suffix} remaining", {
            days,
            suffix: this._pluralSuffix(days),
          }),
        });
        planCard.createDiv({
          cls: `learnkit-coach-switcher-plan-overview ${statusBadge.toneClass}`,
          text: this._tx(statusBadge.token, statusBadge.fallback),
        });

        planCard.addEventListener("click", () => {
          this._selectedPlanScopeId = id;
          renderSelectedPlanBody();
        });

        continue;
      }

      if (idx === firstEmptySlot && freshPlans.length < maxPlans) {
        const addCard = slot.createEl("button", {
          cls: "card learnkit-coach-switcher-plan-card learnkit-coach-switcher-plan-card is-create",
        });
        addCard.type = "button";
        addCard.setAttr("aria-label", this._tx("ui.view.coach.switcher.addPlan", "Add plan"));
        createSlotIndicator(addCard, idx, false);
        addCard.createDiv({
          cls: "learnkit-coach-switcher-create-title learnkit-coach-switcher-create-title",
          text: this._tx("ui.view.coach.switcher.createPlan", "Create plan"),
        });
        addCard.createDiv({
          cls: "learnkit-coach-switcher-create-copy learnkit-coach-switcher-create-copy",
          text: this._tx("ui.view.coach.switcher.createPlanBody", "Create a new study plan"),
        });
        addCard.addEventListener("click", () => {
          this._openCreateWizard();
          void this._render();
        });
        continue;
      }

      const placeholder = slot.createDiv({ cls: "card learnkit-coach-switcher-plan-card learnkit-coach-switcher-plan-card is-placeholder" });
      createSlotIndicator(placeholder, idx, false);
      placeholder.createDiv({
        cls: "learnkit-coach-switcher-placeholder-title learnkit-coach-switcher-placeholder-title",
        text: this._tx("ui.view.coach.switcher.empty", "Nothing here yet"),
      });
      placeholder.createDiv({
        cls: "learnkit-coach-switcher-placeholder-copy learnkit-coach-switcher-placeholder-copy",
        text: this._tx("ui.view.coach.switcher.emptyBody", "Add a plan to fill this slot."),
      });
    }

    refreshSelectedCardState();

    renderSelectedPlanBody();
  }

  private _renderSelectedPlanBody(host: HTMLElement, selectedPlan: CoachPlanRow, now: number): void {
    if (!this._coachDb) return;

    const health = this._computeHealthForPlan(selectedPlan, now);

    try {
      this._chartsRoot?.unmount();
    } catch {
      // no-op
    }
    this._chartsRoot = null;

    try {
      this._readinessRoot?.unmount();
    } catch {
      // no-op
    }
    this._readinessRoot = null;

    const topRow = host.createDiv({ cls: "learnkit-coach-dashboard-top-row learnkit-coach-dashboard-top-row" });
    this._renderScopeCard(topRow, selectedPlan, now);

    const healthHost = topRow.createDiv({ cls: "learnkit-coach-health-host learnkit-coach-health-host" });
    this._mountHealthPanel(healthHost, health);

    const readinessHost = host.createDiv({ cls: "learnkit-coach-chart-host learnkit-coach-chart-host" });
    const selectedScope = this._scopeFromParts(selectedPlan.scope_type, selectedPlan.scope_key, selectedPlan.scope_name);
    const { points, todayIndex, startLabel, endLabel, totalDays } = this._buildReadinessTimeline(selectedPlan, selectedScope, now);
    this._mountReadinessChart(readinessHost, points, todayIndex, startLabel, endLabel, totalDays);
  }

  private async _render(): Promise<void> {
    if (!this._coachDb) return;

    const root = this.contentEl;
    this._rootEl = root;

    try {
      this._chartsRoot?.unmount();
    } catch {
      // no-op
    }
    this._chartsRoot = null;

    try {
      this._readinessRoot?.unmount();
    } catch {
      // no-op
    }
    this._readinessRoot = null;
    const animationsEnabled = this.plugin.settings?.general?.enableAnimations ?? true;
    const suppressEntranceAos = this._suppressEntranceAosOnce;
    this._suppressEntranceAosOnce = false;
    root.classList.toggle("learnkit-no-animate", !animationsEnabled);

    if (!this._shellEl) {
      root.empty();
      root.classList.add("learnkit-view-content", "learnkit-view-content", "lk-home-root");
      this.containerEl.addClass("learnkit");
      this._applyMaxWidth();

      const titleFrame = createTitleStripFrame({
        root,
        stripClassName: "lk-home-title-strip learnkit-coach-title-strip",
        rowClassName: "learnkit-inline-sentence w-full flex items-center justify-between gap-[10px]",
        leftClassName: "min-w-0 flex-1 flex flex-col gap-[2px]",
        rightClassName: "flex items-center gap-2",
        prepend: true,
      });
      if (animationsEnabled && !this._didEntranceAos && !suppressEntranceAos) {
        titleFrame.strip.setAttribute("data-aos", "fade-up");
        titleFrame.strip.setAttribute("data-aos-anchor-placement", "top-top");
        titleFrame.strip.setAttribute("data-aos-duration", String(AOS_DURATION));
        titleFrame.strip.setAttribute("data-aos-delay", "0");
      }
      titleFrame.title.classList.add("text-xl", "font-semibold", "tracking-tight");
      titleFrame.title.textContent = this._tx("ui.view.coach.title", "Coach");
      titleFrame.subtitle.classList.add("text-[0.95rem]", "font-normal", "leading-[1.3]", "text-muted-foreground");
      titleFrame.subtitle.textContent = this._tx("ui.view.coach.subtitle", "Build and manage focused study plans.");

      this._shellEl = root.createDiv({ cls: "learnkit-view-content-shell learnkit-view-content-shell lk-home-content-shell flex flex-col gap-4 learnkit-coach-shell learnkit-coach-shell" });
    }

    const shell = this._shellEl;
    if (!shell) return;
    shell.empty();

    if (animationsEnabled && !this._didEntranceAos && !suppressEntranceAos) {
      shell.setAttribute("data-aos", "fade-up");
      shell.setAttribute("data-aos-anchor-placement", "top-top");
      shell.setAttribute("data-aos-delay", "100");
    } else {
      shell.removeAttribute("data-aos");
      shell.removeAttribute("data-aos-anchor-placement");
      shell.removeAttribute("data-aos-delay");
      shell.classList.add("aos-animate", "learnkit-aos-fallback", "learnkit-aos-fallback");
    }

    const plans = await this._healPlanTargets(this._coachDb.listPlans());
    if (!plans.length && !this._wizardVisible) this._wizardVisible = false;

    const scopeOptions = this._scopeOptions();

    if (this._wizardVisible) {
      this._renderWizard(shell, scopeOptions, plans.length > 0);
    } else {
      await this._renderDashboard(shell, plans);
    }

    this._wizardSlide = null;

    if (animationsEnabled && !this._didEntranceAos && !suppressEntranceAos) {
      const maxDelay = cascadeAOSOnLoad(root, {
        stepMs: 0,
        baseDelayMs: 0,
        durationMs: AOS_DURATION,
        overwriteDelays: false,
      });
      const fallbackAfterMs = Math.max(600, Math.floor(maxDelay + AOS_DURATION + 250));
      window.setTimeout(() => {
        const aosElements = root.querySelectorAll("[data-aos]");
        aosElements.forEach((el) => {
          if (!el.isConnected) return;
          const style = getComputedStyle(el);
          if (style.opacity === "0" || style.visibility === "hidden") {
            el.classList.add("learnkit-aos-fallback", "learnkit-aos-fallback");
          }
        });
      }, fallbackAfterMs);
      this._didEntranceAos = true;
    }
  }
}
