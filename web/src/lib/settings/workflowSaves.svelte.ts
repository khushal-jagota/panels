import { SvelteMap } from "svelte/reactivity";
import type { AfterFail } from "../../../../server/shared/workflow";
import type { StageReviewerSetting } from "../../../../server/shared/agentReviewer";
import { PlannerFetchError } from "../api";
import type { StageOwnershipMode, WorkerTypeRecord, WorkerTypeRecordStage } from "../types";
import { isEmpty, partAt, typedPath, undoPatch, unchangedPieces, valuesAt, withOrderLeft, withRestored, withoutNewer, type ProposalPatch, type StageProposal } from "./proposalEdits";
import { EVERY_STAGE, applyChange, proposalOf, isTyped, partOf, same, stageOf, type StageField, type WorkflowChange } from "./workflowEdits";

/* The saves of one Worker type's page. Every edit waits in one line. One save goes out at a time,
   on the record that the last answer returned, so quick edits never conflict with each other.
   After a refusal the page reads the stored record. An edit whose part did not change there goes
   on the new record. Text whose part changed there stays until the person chooses. */

type EditState =
  | "waiting" | "sending"
  /** The server refused it or gave no answer. */
  | "failed"
  /** Its part changed somewhere else. */
  | "changed"
  /** Its stage was removed somewhere else. */
  | "gone";

export type Edit = {
  change: WorkflowChange;
  state: EditState;
  error?: unknown;
  /** The person looks at the saved version, and can still save theirs. */
  showsSaved?: boolean;
  /** On a remove: the edits of the stage that did not save, for when the stage comes back. */
  kept?: Edit[];
};

/** A choice that did not save, so the page shows the stored one. */
export type ChoiceNote = { kind: "failed" } | { kind: "changed" }
  /** The part of the proposal was removed somewhere else. */
  | { kind: "partGone" }
  /** The save got no answer, so the page does not know what the server holds. */
  | { kind: "unknown" } | { kind: "error"; error: unknown };
type KeptStage = { stage: WorkerTypeRecordStage; field: StageField | undefined; before: string };
export type RemovedStage = KeptStage & { kept: Edit[]; wasSent: boolean };

export type WorkflowDoor = {
  save: (record: WorkerTypeRecord, editedFrom: WorkerTypeRecord) => Promise<WorkerTypeRecord>;
  read: () => Promise<WorkerTypeRecord>;
};

type ProposalChange = Extract<WorkflowChange, { kind: "proposal" }>;
const partKey = (change: WorkflowChange): string =>
  `${change.kind}:${change.stage}${change.kind === "proposal" ? `:${typedPath(change.patch)}` : ""}`;
/** The notes about the proposal of a stage stand under its card, and not under its name. */
export const proposalNote = (stage: string): string => `proposal:${stage}`;
const noteKey = ({ kind, stage }: WorkflowChange): string => (kind === "proposal" ? proposalNote(stage) : stage);
const stageOfNote = (key: string): string => key.replace(/^proposal:/, "");
/** Two edits of the words of one part as one edit. */
const joined = (older: ProposalChange, newer: ProposalChange): ProposalChange => {
  const path = typedPath(newer.patch)!;
  return { ...newer, patch: { ...newer.patch, set: { [path]: { ...older.patch.set[path], ...newer.patch.set[path] } } } };
};
const isCode = (error: unknown, ...codes: string[]): boolean => error instanceof PlannerFetchError && codes.includes(error.code);
/** A server that failed can hold the save too, as after an answer that got lost. */
const gaveNoAnswer = (error: unknown): boolean => isCode(error, "timeout", "network", "bad_json")
  || (error instanceof PlannerFetchError && (error.status ?? 0) >= 500);

export class WorkflowSaves {
  saved: WorkerTypeRecord = $state.raw(null!);
  edits: readonly Edit[] = $state.raw([]);
  /** Stages that somebody else removed while this page holds text for them. */
  gone: readonly KeptStage[] = $state.raw([]);
  removed: RemovedStage | null = $state.raw(null);
  readonly notes = new SvelteMap<string, ChoiceNote>();
  /** The stage whose text a person is typing now. */
  typing: string | null = null;
  #door: WorkflowDoor;
  #running = false;
  /** Records that went out with no clear answer. The server holds one of them, or can still store
   *  one, until a later save has its answer. */
  #unsure: readonly WorkerTypeRecord[] = [];
  /** The page must read the stored record before it sends again. */
  #mustRead = false;

  constructor(record: WorkerTypeRecord, door: WorkflowDoor) {
    this.saved = record;
    this.#door = door;
  }

  /** What the page shows: the stored record with every edit of this page on it. This is not a
   *  `$derived`: one that the first page makes stops with that page, and these saves live longer. */
  get shown(): WorkerTypeRecord {
    return this.edits.reduce((record, edit) => (edit.showsSaved ? record : applyChange(record, edit.change)), this.#withGone(this.saved));
  }

  get idle(): boolean {
    return !this.#running && this.edits.length === 0;
  }

  /** A save is out, or waits for its turn. */
  get busy(): boolean {
    return this.#running;
  }

  editOf(kind: WorkflowChange["kind"], stage: string): Edit | undefined {
    return this.edits.findLast((edit) => edit.change.kind === kind && edit.change.stage === stage);
  }

  isGone(stage: string): boolean {
    return this.gone.some((item) => item.stage.id === stage);
  }

  hasProblem(stage: string): boolean {
    return this.notes.has(stage) || this.notes.has(proposalNote(stage))
      || this.edits.some((edit) => edit.change.stage === stage && ["failed", "changed", "gone"].includes(edit.state));
  }

  /* ---------- Edits ---------- */

  /** `from` is the value that the person started from. */
  type(change: Extract<WorkflowChange, { kind: "text" | "learned" | "questions" | "name" }>, from: unknown): void {
    if (change.kind === "name") this.notes.delete(change.stage);
    const key = partKey(change);
    const older = this.edits.find((edit) => partKey(edit.change) === key && edit.state !== "sending");
    const before = partOf(this.shown, change);
    if (older) this.#drop(older);
    const sending = this.edits.some((edit) => partKey(edit.change) === key);
    if (!sending && !this.#mustRead && this.#isStored(change, this.saved)) return;
    const state: EditState = this.isGone(change.stage) ? "gone"
      : !same(from, before) || (older?.state === "changed" && !older.showsSaved) ? "changed" : "waiting";
    this.edits = [...this.edits, { change, state }];
    void this.#run();
  }

  /** Changes the proposal of a stage. `from` is the proposal that the person started from. */
  propose(stage: string, patch: ProposalPatch, from: StageProposal): void {
    if (isEmpty(patch)) return;
    this.notes.delete(proposalNote(stage));
    const shown = stageOf(this.shown, stage);
    const unsaved = this.edits.flatMap(({ change: other }) => (other.kind === "proposal" && other.stage === stage ? other.patch.add.map(({ path }) => path) : []));
    if (shown) patch = withOrderLeft(patch, proposalOf(shown), unsaved);
    let change: ProposalChange = { kind: "proposal", stage, patch };
    const now = partOf(this.shown, change);
    const path = typedPath(patch);
    if (now === undefined) { this.notes.set(proposalNote(stage), { kind: "partGone" }); return; }
    const waits = (edit: Edit): edit is Edit & { change: ProposalChange } =>
      edit.change.kind === "proposal" && edit.change.stage === stage && edit.state !== "sending";
    let isChanged = path !== null && !same(now, valuesAt(from, patch));
    if (path !== null) {
      const older = this.edits.find((edit) => waits(edit) && partKey(edit.change) === partKey(change)) as (Edit & { change: ProposalChange }) | undefined;
      if (older) {
        change = joined(older.change, change);
        isChanged ||= older.state === "changed" && !older.showsSaved;
        this.#drop(older);
      }
    }
    for (const edit of this.edits.filter(waits)) {
      change = { ...change, patch: withRestored(change.patch, edit.change.patch) };
      this.#giveWay(edit, patch);
    }
    this.edits = [...this.edits, { change, state: this.isGone(stage) ? "gone" : isChanged ? "changed" : "waiting" }];
    void this.#run();
  }

  /** Takes back the change from `was` to `is`. What changed after it stays. */
  undoProposal(stage: string, was: StageProposal, is: StageProposal): void {
    const shown = stageOf(this.shown, stage);
    if (!shown) return;
    const now = proposalOf(shown);
    this.propose(stage, undoPatch(was, is, now), now);
  }

  /** The first edit of the proposal that needs an answer of the person. */
  proposalProblem(stage: string): Edit | undefined {
    return this.edits.find(({ change, state }) => change.kind === "proposal" && change.stage === stage && ["failed", "changed", "gone"].includes(state));
  }

  own(stage: string, value: StageOwnershipMode): void {
    this.#choose({ kind: "owner", stage, value });
  }

  review(stage: string, value: StageReviewerSetting | undefined): void {
    this.#choose({ kind: "reviewer", stage, value });
  }

  afterFail(stage: string, value: AfterFail | undefined): void {
    this.#choose({ kind: "after_fail", stage, value });
  }

  move(stage: string, before: string): void {
    this.#choose({ kind: "move", stage, before });
  }

  #choose(change: WorkflowChange): void {
    this.notes.delete(change.stage);
    const shown = this.shown;
    if (applyChange(shown, change) === shown) return;
    this.edits = [...this.edits, { change, state: "waiting" }];
    void this.#run();
  }

  /** A stage that is not on the server yet. It saves when the page gives it a name. */
  newStage(): { stage: WorkerTypeRecordStage; field: StageField } {
    // Two people can add a stage at once, so a number in order would give both the same identifier.
    const name = `step_${Math.random().toString(36).slice(2, 7)}`;
    const id = `needs_${name}`;
    return {
      stage: { id, label: "", gating_field: name, is_terminal: false, ownership_mode: "worker", instructions: "" },
      field: { id: name, label: "" }
    };
  }

  add(stage: WorkerTypeRecordStage, field: StageField, before: string): void {
    this.edits = [...this.edits, { change: { kind: "add", stage: stage.id, added: stage, field, before }, state: "waiting" }];
    void this.#run();
  }

  remove(id: string): void {
    this.notes.delete(id);
    const shown = this.shown;
    const stage = stageOf(shown, id);
    if (!stage) return;
    const before = shown.stages[shown.stages.indexOf(stage) + 1]?.id ?? "";
    // Undo puts back what the server will hold, and then these edits on top of it.
    const kept = this.edits.filter((edit) => edit.change.stage === id && edit.state !== "sending" && edit.change.kind !== "move");
    const moves = this.edits.filter((edit) => edit.change.stage === id && edit.state !== "sending" && edit.change.kind === "move");
    this.edits = this.edits.filter((edit) => !kept.includes(edit) && !moves.includes(edit));
    if (this.isGone(id)) {
      this.gone = this.gone.filter((item) => item.stage.id !== id);
      this.removed = null;
      return;
    }
    const left = stageOf(this.shown, id);
    const field = shown.fields.find((item) => item.id === stage.gating_field);
    this.removed = { stage: left ?? stage, field, before, kept, wasSent: left !== undefined };
    if (!left) return;
    this.edits = [...this.edits, { change: { kind: "remove", stage: id }, state: "waiting", kept }];
    void this.#run();
  }

  undoRemove(): void {
    const removed = this.removed;
    if (!removed) return;
    this.removed = null;
    const id = removed.stage.id;
    const waiting = this.edits.find((edit) => edit.change.kind === "remove" && edit.change.stage === id && edit.state === "waiting");
    const sending = this.edits.find((edit) => edit.change.kind === "remove" && edit.change.stage === id && edit.state === "sending");
    if (sending) this.#put(sending, { kept: [] });
    if (waiting) this.#drop(waiting);
    // An earlier remove with no answer can have taken the stage away.
    const canBeAway = !waiting || this.#unsure.some((sent) => !stageOf(sent, id));
    if (canBeAway && removed.wasSent && removed.field)
      this.edits = [...this.edits, { change: { kind: "add", stage: id, added: removed.stage, field: removed.field, before: removed.before }, state: "waiting" }];
    this.edits = [...this.edits, ...removed.kept];
    void this.#run();
  }

  forgetRemoved(removed: RemovedStage): void {
    if (this.removed === removed) this.removed = null;
  }

  /* ---------- Answers to a problem ---------- */

  retry(edit: Edit): void {
    this.#put(edit, { state: "waiting", error: undefined });
    // The card has one line for all the edits of its proposal.
    if (edit.change.kind === "proposal")
      for (const { change, state } of this.edits)
        if (state === "failed" && change.kind === "proposal" && change.stage === edit.change.stage) this.#put({ change, state }, { state: "waiting", error: undefined });
    void this.#run();
  }

  showSaved(edit: Edit): void {
    this.#put(edit, { showsSaved: true });
  }

  saveMine(edit: Edit): void {
    this.#put(edit, { state: "waiting", showsSaved: false });
    void this.#run();
  }

  /** The person saw the saved version and went on. */
  leaveStage(stage: string): void {
    this.edits = this.edits.filter((edit) => !(edit.change.stage === stage && edit.showsSaved));
  }

  /** The person typed nothing in the stage that somebody else removed. */
  stopTyping(): void {
    this.typing = null;
    this.gone = this.gone.filter((item) => this.edits.some((edit) => edit.change.stage === item.stage.id));
  }

  /* ---------- The line of saves ---------- */

  /** A newer read of the stored record. While a save is out, its answer is newer. */
  receive(record: WorkerTypeRecord): void {
    if (this.#running || record === this.saved) return;
    this.#adopt(record);
    void this.#run();
  }

  /** The page closes: one request with every edit that can still go. `ahead` is the record that a
   *  save on its way leaves behind. */
  lastSave(): { record: WorkerTypeRecord; editedFrom: WorkerTypeRecord } | null {
    const ahead = this.edits.filter((edit) => edit.state === "sending").reduce((record, edit) => applyChange(record, edit.change), this.saved);
    const record = this.edits.filter((edit) => edit.state === "waiting" || (edit.state === "failed" && gaveNoAnswer(edit.error))).reduce((next, edit) => applyChange(next, edit.change), ahead);
    return record === ahead ? null : { record, editedFrom: ahead };
  }

  #next(): Edit | undefined {
    return this.edits.find((edit) => {
      if (edit.state !== "waiting") return false;
      const { kind, stage } = edit.change;
      // The edits of a new stage wait until the stage itself is there.
      if (kind === "add" || stage === EVERY_STAGE) return true;
      // The words of a new part wait until the part itself is there.
      if (stageOf(this.saved, stage) === undefined) return false;
      return edit.change.kind !== "proposal" || (partOf(this.saved, edit.change) !== undefined && !this.#standsBehind(edit));
    });
  }

  /** An earlier edit still has to add a part, and this one can name it. */
  #standsBehind(edit: Edit): boolean {
    return this.edits.slice(0, this.edits.indexOf(edit)).some(({ change, showsSaved }) =>
      !showsSaved && change.kind === "proposal" && change.stage === edit.change.stage && change.patch.add.some(({ path }) => {
        const stage = stageOf(this.saved, change.stage);
        return !stage || !partAt(proposalOf(stage), path);
      }));
  }

  async #run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (let edit = this.#next(); edit; edit = this.#next()) await this.#send(edit);
    } finally {
      this.#running = false;
    }
  }

  async #send(waiting: Edit): Promise<void> {
    if (this.#mustRead) {
      let stored: WorkerTypeRecord;
      try { stored = await this.#read(); } catch (error) { this.#fail(waiting, error, { kind: "failed" }); return; }
      this.#adopt(stored);
      return;
    }
    const from = this.saved;
    const record = applyChange(from, waiting.change);
    if (this.#isStored(waiting.change, from)) { this.#drop(waiting); return; }
    const edit = this.#put(waiting, { state: "sending" });
    const leaves = waiting.change.kind === "remove" ? stageOf(from, waiting.change.stage) : undefined;
    // Undo brings back what this save takes away, and the stage can be newer than when the person removed it.
    if (leaves && this.removed?.stage.id === leaves.id)
      this.removed = { ...this.removed, stage: leaves, field: from.fields.find((field) => field.id === leaves.gating_field) };
    let answer: WorkerTypeRecord;
    try {
      answer = await this.#door.save(record, from);
    } catch (error) {
      await this.#afterFailure(edit, error, from, record);
      return;
    }
    this.saved = answer;
    this.#unsure = [];
    this.#drop(edit);
    // The connection is back, so text that got no answer goes out again by itself.
    this.edits = this.edits.map((item) => (item.state === "failed" && gaveNoAnswer(item.error) ? { ...item, state: "waiting" as const } : item));
  }

  async #afterFailure(edit: Edit, error: unknown, from: WorkerTypeRecord, record: WorkerTypeRecord): Promise<void> {
    const refused = isCode(error, "revision_conflict");
    const saidSaved = isCode(error, "skill_save_incomplete");
    const isUnclear = saidSaved || gaveNoAnswer(error);
    if (isUnclear) {
      this.#unsure = [...this.#unsure, record];
      this.#mustRead = true;
    }
    if (!refused && !isUnclear) { this.#fail(edit, error, { kind: "failed" }); return; }
    let stored: WorkerTypeRecord;
    try { stored = await this.#read(); } catch { this.#fail(edit, error, { kind: refused ? "failed" : "unknown" }); return; }
    this.#put(edit, { state: "waiting" });
    this.#adopt(stored);
    if (saidSaved) this.notes.set(noteKey(edit.change), { kind: "error", error });
    const left = this.edits.find((item) => item.change === edit.change);
    if (!left || this.#hasNewer(left) || left.state !== "waiting") return;
    if (applyChange(stored, left.change) === stored) { this.#drop(left); return; }
    // The record is new, so the edit goes out again on it. Without that, the same refusal would repeat.
    if (refused && !same(stored, from)) return;
    this.#fail(left, error, { kind: "failed" });
  }

  async #read(): Promise<WorkerTypeRecord> {
    const stored = await this.#door.read();
    this.#mustRead = false;
    return stored;
  }

  #fail(edit: Edit, error: unknown, note: ChoiceNote): void {
    const { change } = edit;
    const removal = this.edits.find((item) => item.change.kind === "remove" && item.change.stage === change.stage);
    if (removal && removal.change !== change && change.kind !== "move") {
      // The stage left the page after this edit went out. Undo still brings the edit back.
      this.#drop(edit);
      const isNew = change.kind === "add";
      const kept: Edit[] = [{ ...edit, state: "waiting" }, ...(removal.kept ?? [])];
      if (isNew) this.#drop(removal);
      else this.#put(removal, { kept });
      if (this.removed?.stage.id === change.stage) this.removed = { ...this.removed, wasSent: !isNew, kept };
      return;
    }
    if (this.#hasNewer(edit)) return;
    if (change.kind === "proposal") {
      const at = this.edits.findIndex((item) => item.change === change);
      let left: Edit | undefined = edit;
      for (const newer of this.edits.slice(at + 1))
        if (left && newer.change.kind === "proposal" && newer.change.stage === change.stage) left = this.#giveWay(left, newer.change.patch);
      if (left) this.#put(left, { state: "failed", error });
      return;
    }
    // Long text and a new stage stay on the page with Try again. A choice and a new name go back.
    if (change.kind === "text" || change.kind === "learned" || change.kind === "questions" || change.kind === "add") this.#put(edit, { state: "failed", error });
    else this.#giveBack(edit, note);
  }

  /** A newer edit of the same text takes the place of this one. */
  #hasNewer(edit: Edit): boolean {
    const { change } = edit;
    const isSame = (item: Edit) => item.change !== change && partKey(item.change) === partKey(change);
    if (!isTyped(change)) return false;
    const newer = this.edits.findLast(isSame);
    if (!newer) return false;
    // The newer edit can hold other fields of the same part.
    if (change.kind === "proposal")
      this.edits = this.edits.map((item) => (item === newer
        ? { ...item, change: joined(change, item.change as ProposalChange), state: edit.state === "changed" ? "changed" : item.state } : item));
    this.#drop(edit);
    return true;
  }

  /** The record holds the edit already. A record with no clear answer can still replace it, so an
   *  edit that such a record does not hold goes out too. */
  #isStored(change: WorkflowChange, record: WorkerTypeRecord): boolean {
    return [record, ...this.#unsure].every((held) => partOf(held, change) !== undefined && applyChange(held, change) === held
      || change.kind === "remove" && !stageOf(held, change.stage));
  }

  /** The page shows the stored choice again, and says so. */
  #giveBack(edit: Edit, note: ChoiceNote): void {
    this.#drop(edit);
    const { kind, stage } = edit.change;
    if (kind === "remove") {
      const again = this.removed?.stage.id === stage ? this.removed : null;
      this.edits = [...this.edits, ...(again?.kept ?? edit.kept ?? [])];
      if (again) this.removed = null;
      // Undo already brings the stage back, and the person asked for that.
      if (this.#isComing(stage)) return;
    }
    this.notes.set(noteKey(edit.change), note);
    // Words for a part that does not come now have no place.
    if (kind === "proposal")
      this.edits = this.edits.filter((item) => item.change.kind !== "proposal" || item.change.stage !== stage || item.state === "sending" || partOf(this.shown, item.change) !== undefined);
  }

  /** A stage that this page puts there: a new one, or one that Undo brings back. */
  #isComing(id: string): boolean {
    return this.edits.findLast(({ change }) => change.stage === id && (change.kind === "add" || change.kind === "remove"))?.change.kind === "add";
  }

  /** Takes a record that this page did not write, and compares the part of each edit with it. */
  #adopt(record: WorkerTypeRecord): void {
    const was = this.saved;
    const shown = this.shown;
    const lost = shown.stages.filter((stage) => !stageOf(record, stage.id) && stageOf(was, stage.id) && !this.#isComing(stage.id)
      && (this.typing === stage.id || this.edits.some((edit) => edit.change.stage === stage.id && isTyped(edit.change))));
    this.gone = [
      ...this.gone.filter((item) => !stageOf(record, item.stage.id)),
      ...lost.map((stage) => ({
        stage,
        field: shown.fields.find((field) => field.id === stage.gating_field),
        before: shown.stages[shown.stages.indexOf(stage) + 1]?.id ?? ""
      }))
    ];
    this.saved = record;
    const seen = new Set<WorkflowChange>();
    // An edit can come back while this runs, and it is compared too.
    for (let edit = this.edits[0]; edit; edit = this.edits.find((item) => !seen.has(item.change))!) {
      const { change } = edit;
      seen.add(change);
      // Undo came after this remove. The remove must not go out again, because Undo can be lost behind it.
      if (change.kind === "remove" && (this.#isComing(change.stage) || !stageOf(record, change.stage))) { this.#drop(edit); continue; }
      // The edits before a waiting one can still change its part, so #send decides whether it is stored.
      const isDone = applyChange(record, change) === record;
      if (change.kind === "add") { if (isDone && edit.state !== "waiting") this.#drop(edit); continue; }
      if (change.kind !== "remove" && change.stage !== EVERY_STAGE && !stageOf(record, change.stage)) {
        if (this.#isComing(change.stage)) continue;
        if (this.isGone(change.stage) && isTyped(change)) this.#put(edit, { state: "gone", showsSaved: false });
        else this.#drop(edit);
        continue;
      }
      const now = partOf(record, change);
      if (change.kind === "proposal" && now === undefined) {
        // The part is not there. This page can still hold the edit that adds it.
        if (partOf(was, change) !== undefined && partOf(this.shown, change) === undefined) { this.#drop(edit); this.notes.set(noteKey(change), { kind: "partGone" }); }
        continue;
      }
      if (isDone) { if (edit.state !== "waiting") this.#drop(edit); continue; }
      if (same(now, partOf(was, change)) || this.#unsure.some((sent) => same(partOf(sent, change), now))) continue;
      if (isTyped(change)) { this.#put(edit, { state: "changed" }); continue; }
      // What does not touch the other change still goes out.
      const before = stageOf(was, change.stage), after = stageOf(record, change.stage);
      const patch = change.kind === "proposal" && before && after ? unchangedPieces(change.patch, proposalOf(before), proposalOf(after)) : null;
      if (change.kind !== "proposal" || !patch || isEmpty(patch)) { this.#giveBack(edit, { kind: "changed" }); continue; }
      const left: Edit = { ...edit, change: { ...change, patch } };
      seen.add(left.change);
      this.edits = this.edits.map((item) => (item.change === change ? left : item));
      this.notes.set(noteKey(change), { kind: "changed" });
    }
    this.notes.forEach((_, stage) => { if (!stageOf(this.shown, stageOfNote(stage))) this.notes.delete(stage); });
  }

  #withGone(record: WorkerTypeRecord): WorkerTypeRecord {
    return this.gone.reduce((next, { stage, field, before }) => applyChange(next,
      { kind: "add", stage: stage.id, added: stage, field: field ?? { id: stage.gating_field ?? "", label: stage.label }, before }), record);
  }

  /** Edits are replaced, not changed, so that the page sees each step. */
  #put(edit: Edit, update: Partial<Edit>): Edit {
    const next = { ...edit, ...update };
    this.edits = this.edits.map((item) => (item.change === edit.change ? next : item));
    return next;
  }

  /** Takes out of an unsent edit what a newer one replaces. Without that, it would come back after the newer one. */
  #giveWay(edit: Edit, newer: ProposalPatch): Edit | undefined {
    if (edit.change.kind !== "proposal") return edit;
    const patch = withoutNewer(edit.change.patch, newer);
    if (same(patch, edit.change.patch)) return edit;
    if (isEmpty(patch)) { this.#drop(edit); return undefined; }
    const next: Edit = { ...edit, change: { ...edit.change, patch } };
    this.edits = this.edits.map((item) => (item.change === edit.change ? next : item));
    return next;
  }

  #drop(edit: Edit): void {
    this.edits = this.edits.filter((item) => item.change !== edit.change);
  }
}
