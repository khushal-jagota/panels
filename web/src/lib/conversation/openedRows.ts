import { getContext, setContext } from "svelte";
import { SvelteSet } from "svelte/reactivity";

type OpenedRows = { folds: Set<string>; tools: SvelteSet<string>; runs: SvelteSet<string>; lines: SvelteSet<string> };
const conversations = new Map<string, OpenedRows>();

/** The lines of a conversation that the person opened. They last as long as the window. */
export function openedRowsOf(conversationId: string): OpenedRows {
  let rows = conversations.get(conversationId);
  if (!rows) conversations.set(conversationId, rows = { folds: new Set(), tools: new SvelteSet(), runs: new SvelteSet(), lines: new SvelteSet() });
  return rows;
}

type TranscriptPlace = { conversationId: string; rowKey: string };
const TRANSCRIPT_PLACE = Symbol("transcript place");

/** Names the row that is drawn, so each line in it stays open when the row leaves the page and comes back. */
export function placeInTranscript(place: () => TranscriptPlace): void {
  setContext(TRANSCRIPT_PLACE, place);
}

export function openedLine(part: () => string): { readonly open: boolean; toggle: () => void } {
  const place = getContext<(() => TranscriptPlace) | undefined>(TRANSCRIPT_PLACE);
  // A set that is first made inside a derived value never tells that value about a change.
  if (place) openedRowsOf(place().conversationId);
  const alone = new SvelteSet<string>();
  const lines = () => place ? openedRowsOf(place().conversationId).lines : alone;
  const key = () => `${place?.().rowKey ?? ""}/${part()}`;
  return {
    get open() { return lines().has(key()); },
    toggle: () => { if (!lines().delete(key())) lines().add(key()); },
  };
}
