import { untrack } from "svelte";
import type { Choice, Field, NewPage, NotebookChange, ReadValue, Value, ValueChange } from "../../../../server/shared/notebook.ts";
import type { Stopped } from "../../../../server/things/contracts.ts";
import type { Send, WindowChange } from "./contracts";

/** A change of the notebook that stands before the change of the value, in the same act. */
type Before = NotebookChange;
type Unsent = { readonly id: string; readonly wants: Value | null; readonly changes: readonly WindowChange[] };
export interface Question {
  readonly words: string;
  readonly answers: readonly { readonly line: string; readonly run: () => void }[];
}
interface Given {
  readonly pageId: string;
  readonly field: Field;
  readonly value: ReadValue | undefined;
  readonly send: Send;
  /** How a value reads in a question. */
  readonly say: (value: Value | null) => string;
  /** Opens the field again with these words. Null for a type without typed words. */
  readonly edit: ((words: string) => void) | null;
}
const same = (one: unknown, other: unknown) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/**
 * What a person did to one value. It shows at once, and stays until the home gives another value than
 * the one that stood there. If the writer stops the change, `question` says why and what can be done.
 */
export class ValueEdit {
  readonly #given: () => Given;
  #mine = $state.raw<{ readonly wants: Value | null; readonly choice: Choice | null; readonly over: ReadValue | undefined } | null>(null);
  #onTheirWay = $state(0);
  #last = "";
  /** The home showed the newest edit already, while its answer was still on the way. */
  #arrived = false;
  question = $state.raw<Question | null>(null);

  /** Call it while a component starts. */
  constructor(given: () => Given) {
    this.#given = given;
    const home = $derived(JSON.stringify(given().value ?? null));
    $effect(() => { void home; untrack(() => this.#homeChanged()); });
  }

  /** Once the home takes over, the edit is gone. Else an undo back to the old value would show it again. */
  #homeChanged(): void {
    const mine = this.#mine, { value } = this.#given();
    if (!mine || this.question) return;
    if (this.#onTheirWay) this.#arrived ||= same(value?.value, mine.wants);
    else if (!same(value, mine.over)) this.#mine = null;
  }

  readonly #shown = $derived.by(() => this.#mine && (this.#onTheirWay || this.question || same(this.#mine.over, this.#given().value)) ? this.#mine : null);
  /** Null while the value of the home shows. */
  get mine(): { readonly wants: Value | null; readonly choice: Choice | null } | null { return this.#shown; }
  get value(): Value | null { return this.#shown ? this.#shown.wants : this.#given().value?.value ?? null; }

  set(wants: Value | null, before: readonly Before[] = [], choice: Choice | null = null): void {
    const { pageId, field, value } = this.#given();
    const saw = this.question ? value?.value ?? null : this.value;
    if (!this.question && same(saw, wants)) return;
    const change: ValueChange = {
      writer: field.writer!,
      about: [{ kind: "page", id: pageId, part: null, field: `value:${field.id}` }],
      saw,
      wants
    };
    void this.#send({ id: crypto.randomUUID(), wants, changes: [...before, change].map((one, number) => ({ ...one, number })) }, choice);
  }

  async #send(act: Unsent, choice: Choice | null): Promise<void> {
    this.question = null;
    this.#mine = { wants: act.wants, choice, over: this.#given().value };
    this.#last = act.id;
    this.#arrived = false;
    this.#onTheirWay += 1;
    const stopped = await this.#answer(act);
    this.#onTheirWay -= 1;
    // A newer change of the same value speaks for itself.
    if (stopped && this.#last === act.id) this.question = this.#ask(act, choice, ...stopped);
    if (!this.#onTheirWay && !this.question && this.#mine) this.#mine = this.#arrived ? null : { ...this.#mine, over: this.#given().value };
  }

  /** The change that stopped, and its answer. */
  async #answer({ id, changes }: Unsent): Promise<[WindowChange, Stopped] | null> {
    // A writer knows a new page of another writer only after the first call is saved.
    const calls = changes.some(({ writer }) => writer !== changes[0]!.writer) ? changes.map((one) => [one]) : [changes];
    for (const call of calls) {
      try {
        const answers = await this.#given().send({ id }, call);
        for (const change of call) {
          const answer = answers.get(change.number);
          if (answer && answer.is !== "saved" && answer.is !== "waits_for_yes") return [change, answer as Stopped];
        }
      } catch (error) {
        return [call[0]!, { is: "refused", why: error instanceof Error ? error.message : String(error) }];
      }
    }
    return null;
  }

  #ask(act: Unsent, choice: Choice | null, change: WindowChange, answer: Stopped): Question {
    const { say, edit } = this.#given();
    const leave = { line: "Leave it as it was", run: () => this.#forget() };
    const again = (changed = change) => () => void this.#send({ ...act, changes: act.changes.map((one) => (one.number === change.number ? changed : one)) }, choice);
    if (answer.is === "choose") {
      return { words: answer.question, answers: [...answer.choices.map(({ line, about, words }) => ({ line, run: again({ ...change, about, words }) })), leave] };
    }
    if (answer.is === "changed_since") {
      const now = answer.now as Value | null;
      return { words: `Somebody changed this to ${say(now)}.`, answers: [
        { line: `Keep ${say(now)}`, run: () => this.#forget() },
        // The home knows this act with the old `saw`, so it is a new one.
        { line: `Change it to ${say(act.wants)}`, run: () => void this.#send({ id: crypto.randomUUID(), wants: act.wants, changes: [{ ...change, number: 0, saw: now }] }, choice) }
      ] };
    }
    const typed = act.wants?.is === "written" ? act.wants.words : null;
    return { words: answer.why, answers: [
      ...(edit && typed !== null ? [{ line: "Edit", run: () => edit(typed) }] : []),
      { line: "Try again", run: again() },
      leave
    ] };
  }

  #forget(): void { this.question = null; this.#mine = null; }
}

/** A new page at the end of this list, for a link to it. */
export function newPageInList(id: string, name: string, list_id: string): Before {
  const page: NewPage = { name, place: { parent_id: null, before: null }, in_lists: [{ list_id, place: { before: null } }], values: {} };
  return { writer: "notebook", about: [{ kind: "page", id, part: null, field: null }], saw: null, wants: page };
}
export function newChoice(field_id: string, { id, name, colour, ends_here }: Choice): Before {
  return { writer: "notebook", about: [{ kind: "field", id: field_id, part: null, field: `choice:${id}` }], saw: null, wants: { name, colour, ends_here } };
}
