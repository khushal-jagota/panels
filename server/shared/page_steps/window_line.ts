import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from 'prosemirror-state';
import { Step } from 'prosemirror-transform';
import { put_back, type LostWords } from './lost_words.ts';
import { rebase, type UnsentStep } from './rebase.ts';

/** The steps of one save, as the home keeps them. */
export interface SentSteps {
  /** The window that made them. */
  readonly client: string;
  readonly steps: readonly unknown[];
}
/** What a window sends. The home takes it only if `at` is still the newest place. */
export interface StepsToSend extends SentSteps {
  readonly at: number;
}

interface LineState {
  /** How many steps of the home this window has. */
  readonly at: number;
  readonly client: string;
  readonly unsent: readonly UnsentStep[];
}
interface Received {
  readonly state: LineState;
  readonly lost: readonly LostWords[];
}

const key = new PluginKey<LineState>('page_line');

/** Keeps the text of an open page together with the home. `client` is random and new for each window. */
export function page_line(at: number, client: string): Plugin<LineState> {
  return new Plugin<LineState>({
    key,
    state: {
      init: () => ({ at, client, unsent: [] }),
      apply(tr, line) {
        const received = tr.getMeta(key) as Received | undefined;
        if (received) return received.state;
        if (!tr.docChanged) return line;
        const made = tr.steps.map((step, index) => ({
          step,
          inverted: step.invert(tr.docs[index]!),
        }));
        return { ...line, unsent: [...line.unsent, ...made] };
      },
    },
    appendTransaction(transactions, _before, state) {
      const lost = transactions.flatMap(
        (tr) => (tr.getMeta(key) as Received | undefined)?.lost ?? [],
      );
      if (lost.length === 0) return null;
      const tr = state.tr;
      put_back(tr, lost);
      return tr.setMeta('addToHistory', false);
    },
  });
}

export const place_of = (state: EditorState): number => key.getState(state)!.at;

/** All that the home does not have yet, or null. Until the home answers, the page is not saved. */
export function steps_to_send(state: EditorState): StepsToSend | null {
  const { at, client, unsent } = key.getState(state)!;
  return unsent.length === 0
    ? null
    : { at, client, steps: unsent.map(({ step }) => step.toJSON() as unknown) };
}

/**
 * The newest saves of the home, in their order and without a gap after `place_of`. They also hold
 * what this window sent, and only then is it saved.
 */
export function receive(state: EditorState, saves: readonly SentSteps[]): Transaction {
  const { at, client, unsent } = key.getState(state)!;
  const incoming = saves.flatMap((save) => save.steps.map((json) => ({ json, by: save.client })));
  let confirmed = 0;
  while (confirmed < unsent.length && incoming[confirmed]?.by === client) confirmed++;
  const theirs = incoming.slice(confirmed).map(({ json }) => Step.fromJSON(state.schema, json));
  const waiting = unsent.slice(confirmed);
  const tr = state.tr;
  const { unsent: kept, lost } = theirs.length
    ? rebase(tr, waiting, theirs)
    : { unsent: waiting, lost: [] };
  // Words that somebody else writes at my cursor go behind it.
  if (state.selection instanceof TextSelection)
    tr.setSelection(
      TextSelection.between(
        tr.doc.resolve(tr.mapping.map(state.selection.anchor, -1)),
        tr.doc.resolve(tr.mapping.map(state.selection.head, -1)),
        -1,
      ),
    );
  // The undo of the editor reads `rebased`, as with `prosemirror-collab`.
  return tr
    .setMeta('rebased', theirs.length ? waiting.length : 0)
    .setMeta('addToHistory', false)
    .setMeta(key, {
      state: { at: at + incoming.length, client, unsent: kept },
      lost,
    } satisfies Received);
}
