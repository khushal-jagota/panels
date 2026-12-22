import { SvelteMap } from "svelte/reactivity";
import { PlannerFetchError } from "../api";
import type { StageOwnershipMode, WorkerTypeRecord, WorkerTypeRecordStage } from "../types";
import { EVERY_STAGE, applyChange, isTyped, partOf, same, stageOf, type StageField, type WorkflowChange } from "./workflowEdits";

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
  /** Values that went out with no clear answer. The server can hold one of them. */
  mayHold: unknown[];
  /** The person looks at the saved version, and can still save theirs. */
  showsSaved?: boolean;
  /** On a remove: the edits of the stage that did not save, for when the stage comes back. */
  kept?: Edit[];
};

/** A choice that did not save, so the page shows the stored one. */
export type ChoiceNote = { kind: "failed" } | { kind: "changed" } | { kind: "error"; error: unknown };
type KeptStage = { stage: WorkerTypeRecordStage; field: StageField | undefined; before: string };
export type RemovedStage = KeptStage & { kept: Edit[]; wasSent: boolean };

export type WorkflowDoor = {
  save: (record: WorkerTypeRecord, editedFrom: WorkerTypeRecord) => Promise<WorkerTypeRecord>;
  read: () => Promise<WorkerTypeRecord>;
};

const partKey = (change: Pick<WorkflowChange, "kind" | "stage">): string => `${change.kind}:${change.stage}`;
const isCode = (error: unknown, ...codes: string[]): boolean => error instanceof PlannerFetchError && codes.includes(error.code);
const gaveNoAnswer = (error: unknown): boolean => isCode(error, "timeout", "network", "bad_json");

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

  editOf(kind: WorkflowChange["kind"], stage: string): Edit | undefined {
    return this.edits.findLast((edit) => edit.change.kind === kind && edit.change.stage === stage);
  }

  isGone(stage: string): boolean {
    return this.gone.some((item) => item.stage.id === stage);
  }

  hasProblem(stage: string): boolean {
    return this.notes.has(stage)
      || this.edits.some((edit) => edit.change.stage === stage && ["failed", "changed", "gone"].includes(edit.state));
  }

  /* ---------- Edits ---------- */

  /** `from` is the value that the person started from. */
  type(change: Extract<WorkflowChange, { kind: "text" | "questions" | "name" }>, from: unknown): void {
    if (change.kind === "name") this.notes.delete(change.stage);
    const key = partKey(change);
    const older = this.edits.find((edit) => partKey(edit.change) === key && edit.state !== "sending");
    const before = partOf(this.shown, change);
    if (older) this.#drop(older);
    const sending = this.edits.some((edit) => partKey(edit.change) === key);
    if (!sending && !older?.mayHold.length && same(partOf(this.saved, change), change.value)) return;
    const state: EditState = this.isGone(change.stage) ? "gone"
      : !same(from, before) || (older?.state === "changed" && !older.showsSaved) ? "changed" : "waiting";
    this.edits = [...this.edits, { change, state, mayHold: older?.mayHold ?? [] }];
    void this.#run();
  }

  own(stage: string, value: StageOwnershipMode): void {
    this.#choose({ kind: "owner", stage, value });
  }

  move(stage: string, before: string): void {
    this.#choose({ kind: "move", stage, before });
  }

  #choose(change: WorkflowChange): void {
    this.notes.delete(change.stage);
    const shown = this.shown;
    if (applyChange(shown, change) === shown) return;
    this.edits = [...this.edits, { change, state: "waiting", mayHold: [] }];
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
    this.edits = [...this.edits, { change: { kind: "add", stage: stage.id, added: stage, field, before }, state: "waiting", mayHold: [] }];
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
    this.edits = [...this.edits, { change: { kind: "remove", stage: id }, state: "waiting", mayHold: [], kept }];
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
    else if (removed.wasSent && removed.field)
      this.edits = [...this.edits, { change: { kind: "add", stage: id, added: removed.stage, field: removed.field, before: removed.before }, state: "waiting", mayHold: [] }];
    this.edits = [...this.edits, ...removed.kept];
    void this.#run();
  }

  forgetRemoved(removed: RemovedStage): void {
    if (this.removed === removed) this.removed = null;
  }

  /* ---------- Answers to a problem ---------- */

  retry(edit: Edit): void {
    this.#put(edit, { state: "waiting", error: undefined });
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
      return kind === "add" || stage === EVERY_STAGE || stageOf(this.saved, stage) !== undefined;
    });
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
    const from = this.saved;
    const record = applyChange(from, waiting.change);
    if (this.#isStored(waiting, from)) { this.#drop(waiting); return; }
    const edit = this.#put(waiting, { state: "sending" });
    let answer: WorkerTypeRecord;
    try {
      answer = await this.#door.save(record, from);
    } catch (error) {
      await this.#afterFailure(edit, error, from, record);
      return;
    }
    this.saved = answer;
    this.#drop(edit);
    // The connection is back, so text that got no answer goes out again by itself.
    this.edits = this.edits.map((item) => (item.state === "failed" && gaveNoAnswer(item.error) ? { ...item, state: "waiting" as const } : item));
  }

  async #afterFailure(edit: Edit, error: unknown, from: WorkerTypeRecord, record: WorkerTypeRecord): Promise<void> {
    const refused = isCode(error, "revision_conflict");
    const saidSaved = isCode(error, "skill_save_incomplete");
    let current = edit;
    if (!refused) {
      // The server can hold what went out, and the edits that wait must not take it for somebody else's.
      this.edits = this.edits.map((item) => ({ ...item, mayHold: [...item.mayHold, partOf(record, item.change)] }));
      current = this.edits.find((item) => item.change === edit.change) ?? edit;
    }
    if (refused || saidSaved || gaveNoAnswer(error)) {
      let stored: WorkerTypeRecord | null = null;
      try { stored = await this.#door.read(); } catch { /* The failure of the save says enough. */ }
      if (stored) {
        this.#put(current, { state: "waiting" });
        this.#adopt(stored);
        const left = this.edits.find((item) => item.change === edit.change);
        if (saidSaved) this.notes.set(edit.change.stage, { kind: "error", error });
        if (!left || this.#hasNewer(left) || left.state !== "waiting") return;
        // The record is new, so the edit goes out again on it. Without that, the same refusal would repeat.
        if (refused && !same(stored, from)) return;
        current = left;
      }
    }
    this.#fail(current, error);
  }

  #fail(edit: Edit, error: unknown): void {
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
    // Long text and a new stage stay on the page with Try again. A choice and a new name go back.
    if (change.kind === "text" || change.kind === "questions" || change.kind === "add") this.#put(edit, { state: "failed", error });
    else this.#giveBack(edit, { kind: "failed" });
  }

  /** A newer edit of the same text takes the place of this one. */
  #hasNewer(edit: Edit): boolean {
    const { change } = edit;
    const isSame = (item: Edit) => item.change !== change && partKey(item.change) === partKey(change);
    if (!isTyped(change) || !this.edits.some(isSame)) return false;
    this.edits = this.edits.filter((item) => item.change !== change)
      .map((item) => (isSame(item) ? { ...item, mayHold: [...edit.mayHold, ...item.mayHold] } : item));
    return true;
  }

  /** The record holds the edit already. After a save with no answer, a record that holds only the
   *  old value can still change, so an edit back to that value goes out too. */
  #isStored({ change, mayHold }: Edit, record: WorkerTypeRecord): boolean {
    return applyChange(record, change) === record
      && (!mayHold.length || !isTyped(change) || mayHold.some((value) => same(value, partOf(record, change))));
  }

  /** The page shows the stored choice again, and says so. */
  #giveBack(edit: Edit, note: ChoiceNote): void {
    this.#drop(edit);
    const { kind, stage } = edit.change;
    if (kind === "remove") {
      this.edits = [...this.edits, ...(edit.kept ?? [])];
      if (this.removed?.stage.id === stage) this.removed = null;
    }
    this.notes.set(stage, note);
  }

  /** Takes a record that this page did not write, and compares the part of each edit with it. */
  #adopt(record: WorkerTypeRecord): void {
    const was = this.saved;
    const shown = this.shown;
    /** A stage that this page puts there: a new one, or one that Undo brings back. */
    const isComing = (id: string) => this.edits.some((edit) => edit.change.kind === "add" && edit.change.stage === id);
    const lost = shown.stages.filter((stage) => !stageOf(record, stage.id) && stageOf(was, stage.id) && !isComing(stage.id)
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
      const isGone = this.isGone(change.stage);
      const isMissing = change.kind !== "remove" && change.kind !== "add" && change.stage !== EVERY_STAGE && !stageOf(record, change.stage);
      if (isMissing && isComing(change.stage)) continue;
      if (!isMissing && !edit.showsSaved && this.#isStored(edit, record)) { this.#drop(edit); continue; }
      if (isGone) {
        if (isTyped(change)) this.#put(edit, { state: "gone" });
        else this.#drop(edit);
        continue;
      }
      if (isMissing) { this.#drop(edit); continue; }
      if (change.kind === "add") continue;
      const now = partOf(record, change);
      if (same(now, partOf(was, change)) || edit.mayHold.some((value) => same(value, now))) continue;
      if (isTyped(change)) this.#put(edit, { state: "changed" });
      else this.#giveBack(edit, { kind: "changed" });
    }
    this.notes.forEach((_, stage) => { if (!stageOf(this.shown, stage)) this.notes.delete(stage); });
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

  #drop(edit: Edit): void {
    this.edits = this.edits.filter((item) => item.change !== edit.change);
  }
}
