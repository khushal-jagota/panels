/** The steps back and forward. A swipe, a key, an arrow, Close and Esc all ask here where the step leads,
 *  and `pageSwipe.ts` alone moves the page there. The window's history is the one list of pages. */
import { hasFile, pageAt, viewAt } from "../pageSwipe/pageAddress";
import type { SwipeDirection } from "../pageSwipe/logic/gesture";
import { replaceAddress } from "./phoneHistory";
import { backInWindow } from "./visit";

/** The part of the Navigation API that the steps read. TypeScript's DOM types lack it. */
type Entry = { key: string; index: number; url: string | null };
type PageHistory = {
  currentEntry: Entry | null;
  entries(): Entry[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
};
/** `key` and `hash` name the page that the step leads to. Both are null for a step inside a frame. */
export type Step = { key: string | null; hash: string | null; turn: () => unknown };

const pageHistory = (): PageHistory | null => (window as unknown as { navigation?: PageHistory }).navigation ?? null;
const hashOf = (entry: Entry): string => new URL(entry.url ?? location.href).hash;
export const entryKey = (): string | undefined => pageHistory()?.currentEntry?.key;

function entryBeside(direction: SwipeDirection): Entry | null {
  const history = pageHistory();
  return history?.entries()[(history.currentEntry?.index ?? -2) + direction] ?? null;
}

const stepTo = (entry: Entry): Step => ({ key: entry.key, hash: hashOf(entry), turn: () => pageHistory()!.traverseTo(entry.key).committed });

let insideFile: ((direction: SwipeDirection) => (() => unknown) | null) | null = null;
/** An open file whose frame has pages of its own gives the steps between them. */
export function offerFileSteps(read: NonNullable<typeof insideFile>): () => void {
  insideFile = read;
  return () => { if (insideFile === read) insideFile = null; };
}

export function stepAt(direction: SwipeDirection): Step | null {
  // A conversation that is open over a file covers the viewer, so the step is the page's.
  const turn = document.querySelector("[data-page-frame] [data-conversation-dock-state='opened']") ? null : insideFile?.(direction);
  if (turn) return { key: null, hash: null, turn };
  const entry = entryBeside(direction);
  return entry && stepTo(entry);
}

let slide: ((direction: SwipeDirection, step: Step) => void) | null = null;
export function slidesPages(run: NonNullable<typeof slide>): () => void {
  slide = run;
  return () => { if (slide === run) slide = null; };
}

function go(direction: SwipeDirection, step: Step): void {
  if (slide) slide(direction, step);
  else void step.turn();
}

export function goBy(direction: SwipeDirection): void {
  const step = stepAt(direction);
  if (step) go(direction, step);
  else if (!pageHistory() && direction < 0) backInWindow();
}

function wayBack(leadsThere: (hash: string) => boolean, passes: (hash: string) => boolean): Entry | null {
  const history = pageHistory();
  for (const entry of history?.entries().slice(0, Math.max(0, history.currentEntry?.index ?? 0)).reverse() ?? []) {
    if (leadsThere(hashOf(entry))) return entry;
    if (!passes(hashOf(entry))) return null;
  }
  return null;
}

/** Closes the open file. `hash` is its page. If the reader came from there, this is the way back. */
export function leaveFile(hash: string, moves: boolean): void {
  const page = pageAt(hash), view = viewAt(hash);
  const entry = wayBack((each) => viewAt(each) === view, (each) => pageAt(each) === page);
  const step = entry ? stepTo(entry) : { key: null, hash, turn: () => replaceAddress(hash) };
  if (moves) go(-1, step);
  else void step.turn();
}

/** Back to a page that the reader saw before. False if it is not behind this one. */
export function goBackTo(hash: string): boolean {
  const entry = wayBack((each) => each === hash, () => true);
  if (entry) go(-1, stepTo(entry));
  return entry !== null;
}

const isFilePage = (hash: string) => hash.startsWith("#/preview?");

/** Whether the step in this direction stays in the files of this page. */
export function fileBeside(direction: SwipeDirection): boolean {
  const entry = entryBeside(direction), here = location.hash;
  if (!entry || !hasFile(hashOf(entry))) return false;
  return pageAt(hashOf(entry)) === pageAt(here) || isFilePage(hashOf(entry)) && isFilePage(here);
}
