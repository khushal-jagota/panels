import { diff, drop, listOf, parentOf, partAt, place, readingOrder, same, setFields, shift, type Side, type StageProposal } from "./proposalEdits";
import { addShape, goodFields, type PartFields, type PartKind } from "./proposalShapes";
import { proposalOf, stageOf } from "./workflowEdits";
import type { WorkflowSaves } from "./workflowSaves.svelte";

type Step = { stage: string; was: StageProposal; is: StageProposal };
export type OpenDetails = { path: string; x: number | undefined; naming: boolean; was: StageProposal };

/** What a person changes in the proposal of the open stage: the details that are open, and Undo. */
export class ProposalEditor {
  /** The open stage, or null when it has no proposal. */
  stage = $state<string | null>(null);
  details = $state.raw<OpenDetails | null>(null);
  /** The settings that the person typed in the open details. */
  typed = $state.raw<PartFields>({});
  /** The part that changed last, so that the card can light it once. */
  changed = $state.raw<{ paths: readonly string[] }>({ paths: [] });
  /** Runs before a change by hand becomes the newest step. */
  beforeStep: () => void = () => {};
  #steps = $state.raw<readonly Step[]>([]);
  /** The path of every part that this page changed or saw go. */
  #used = new Set<string>();
  #saves: WorkflowSaves;

  constructor(saves: WorkflowSaves) {
    this.#saves = saves;
  }

  get proposal(): StageProposal {
    const stage = this.stage === null ? undefined : stageOf(this.#saves.shown, this.stage);
    return stage ? proposalOf(stage) : {};
  }
  /** The proposal with the words under the cursor. */
  get shown(): StageProposal {
    const { proposal, details } = this;
    const part = details && partAt(proposal, details.path);
    return part && Object.keys(this.typed).length ? setFields(proposal, details.path, goodFields(part, this.typed)) : proposal;
  }
  get canUndo(): boolean {
    return this.#steps.at(-1) !== undefined && this.#steps.at(-1)!.stage === this.stage;
  }

  open(path: string, { x, naming = false }: { x?: number; naming?: boolean } = {}): void {
    this.close();
    if (!partAt(this.proposal, path)) return;
    this.details = { path, x, naming, was: this.proposal };
  }
  put(fields: PartFields): void {
    this.typed = { ...this.typed, ...fields };
  }
  /** All the changes in one opening are one change. */
  close(): void {
    const { details, typed, stage } = this;
    if (!details || stage === null) return;
    this.details = null;
    this.typed = {};
    const part = partAt(details.was, details.path);
    if (part && Object.keys(typed).length) this.#save(stage, details.was, setFields(details.was, details.path, goodFields(part, typed)));
  }

  add(kind: PartKind, into?: string, target?: string, side?: Side): string {
    let path = "";
    this.#change((was) => { const added = addShape(was, kind, this.#used, into, target, side); path = added.path; return added.proposal; });
    this.changed = { paths: [path] };
    return path;
  }
  place(path: string, target: string, side: Side): void {
    this.#change((was) => place(was, path, target, side));
  }
  shift(path: string, by: -1 | 1): void {
    this.#change((was) => shift(was, path, by));
    this.changed = { paths: [path] };
  }
  canShift(path: string, by: -1 | 1): boolean {
    const list = readingOrder(this.proposal, parentOf(path));
    return list[list.indexOf(path.split(".").at(-1)!) + by] !== undefined;
  }
  remove(path: string): void {
    // The words that were typed just now go away with the part, and Undo brings them back.
    this.#change((was) => drop(was, path));
  }
  #change(make: (was: StageProposal) => StageProposal): void {
    this.close();
    if (this.stage === null) return;
    const was = this.proposal;
    this.#save(this.stage, was, make(was));
  }
  #save(stage: string, was: StageProposal, is: StageProposal): void {
    if (same(was, is)) return;
    this.beforeStep();
    for (const parent of ["", ...(was.structure ?? []).map(({ id }) => id)])
      for (const { id } of listOf(was, parent)) this.#used.add(parent ? `${parent}.${id}` : id);
    for (const { path } of diff(was, is).add) this.#used.add(path);
    this.#steps = [...this.#steps, { stage, was, is }];
    this.#saves.propose(stage, diff(was, is), was);
  }

  /** A change of The Boss, whose words left the page. Undo can still take it back. */
  keepStep(step: Step): void {
    this.#steps = [...this.#steps, step];
  }
  undo(): void {
    this.close();
    const step = this.#steps.at(-1);
    if (!step || step.stage !== this.stage) return;
    this.#steps = this.#steps.slice(0, -1);
    this.#saves.undoProposal(step.stage, step.was, step.is);
  }
  /** The paths that a change touched. */
  light(was: StageProposal, is: StageProposal): void {
    const { set, add } = diff(was, is);
    this.changed = { paths: [...Object.keys(set), ...add.map(({ path }) => path)] };
  }
}
