import { SvelteSet } from "svelte/reactivity";

type OpenedRows = { folds: Set<string>; tools: SvelteSet<string>; runs: SvelteSet<string> };
const conversations = new Map<string, OpenedRows>();

/** The lines of a conversation that the person opened. They last as long as the window. */
export function openedRowsOf(conversationId: string): OpenedRows {
  let rows = conversations.get(conversationId);
  if (!rows) conversations.set(conversationId, rows = { folds: new Set(), tools: new SvelteSet(), runs: new SvelteSet() });
  return rows;
}
