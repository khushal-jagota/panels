import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from 'prosemirror-state';
import { Step } from 'prosemirror-transform';
import { put_back, type LostWords } from './lost_words.ts';
import type { PageSave, StepsToSend } from './contracts.ts';
import { rebase, type UnsentStep } from './rebase.ts';

interface LineState {
  /** The newest save of the home that this window has. */
  readonly place: string;
  readonly client: string;
  readonly unsent: readonly UnsentStep[];
}
interface Received {
  readonly state: LineState;
  readonly lost: readonly LostWords[];
}

const key = new PluginKey<LineState>('page_line');
const words_back = 'page_words_back';

/** Names the act to which a change in this window belongs. The plugins of `after` are not ready yet. */
export type ActOf = (tr: Transaction, before: EditorState, after: EditorState) => string;

/**
 * Keeps the text of an open page together with the home. `client` is random and new for each window.
 * A window that takes up stored steps after a reload also takes their `client`, or else the home
 * gives its own words back as those of somebody else.
 */
export function page_line(place: string, client: string, act_of: ActOf): Plugin<LineState> {
  return new Plugin<LineState>({
    key,
    state: {
      init: () => ({ place, client, unsent: [] }),
      apply(tr, line, before, after) {
        const received = tr.getMeta(key) as Received | undefined;
        if (received) return received.state;
        if (!tr.docChanged) return line;
        const act = act_of(tr, before, after);
        const made = tr.steps.map((step, index) => ({
          step,
          inverted: step.invert(tr.docs[index]!),
          act,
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
      return tr.setMeta(words_back, true);
    },
  });
}

export const place_of = (state: EditorState): string => key.getState(state)!.place;

/** Words that two writers took from each other come back in a change of this window. */
export const brings_words_back = (tr: Transaction): boolean => tr.getMeta(words_back) === true;

export interface ActToSend {
  readonly act: string;
  readonly sent: StepsToSend;
}
/**
 * All that the home does not have yet, oldest first. Until the home answers, it is not saved. An act
 * stands here twice if another one came between its steps.
 */
export function steps_to_send(state: EditorState): ActToSend[] {
  const { place, client, unsent } = key.getState(state)!;
  const acts: { act: string; sent: StepsToSend & { steps: unknown[] } }[] = [];
  unsent.forEach(({ step, act }, after_mine) => {
    if (acts.at(-1)?.act !== act)
      acts.push({ act, sent: { place, client, after_mine, steps: [] } });
    acts.at(-1)!.sent.steps.push(step.toJSON());
  });
  return acts;
}

/**
 * Takes at least one save of the home: all after `place_of`, in their order. They also hold what this
 * window sent, and only then is it saved.
 */
export function receive(state: EditorState, saves: readonly PageSave[]): Transaction {
  const { client, unsent } = key.getState(state)!;
  let mine = 0;
  const incoming = saves.flatMap((save) =>
    save.steps.map((json) => ({
      json,
      is_mine: save.client === client && ++mine <= unsent.length,
    })),
  );
  let confirmed = 0;
  while (incoming[confirmed]?.is_mine) confirmed++;
  const rest = incoming
    .slice(confirmed)
    .map(({ json, is_mine }) => ({ step: Step.fromJSON(state.schema, json), is_mine }));
  const waiting = unsent.slice(confirmed);
  const tr = state.tr;
  const { unsent: kept, lost } = rest.length
    ? rebase(tr, waiting, rest)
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
  return tr.setMeta(key, {
    state: { place: saves.at(-1)!.id, client, unsent: kept },
    lost,
  } satisfies Received);
}
