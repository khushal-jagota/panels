/** Live HTML loads behind everything else: small pages first, one at a time, and it goes into its
 *  frame only when the person does not type or scroll. */
import { HtmlRead } from "./filedHtml";

/** No key, press or scroll for this long is a quiet moment. */
const QUIET_MS = 300;

export interface QueuedHtml {
  readonly address: string;
  /** Where it stands. */
  readonly element: () => HTMLElement | undefined;
  /** Ends when the page answered or stopped. The HTML is null when it is too long for a text. */
  readonly show: (html: string | null) => Promise<void>;
  readonly fail: (error: unknown) => void;
}
type Waiting = QueuedHtml & { read: HtmlRead; first: boolean };

const waiting = new Set<Waiting>();
let working = false;
let busyAt = -Infinity;
/** Ends the wait for a quiet moment. */
let hurry = () => {};

/** The page takes its turn. `first` puts it ahead of all others, and `leave` takes it out. */
export function queueHtml(page: QueuedHtml): { first(): void; leave(): void } {
  const entry: Waiting = { ...page, read: new HtmlRead(page.address), first: false };
  waiting.add(entry);
  void work();
  return {
    first() { entry.first = true; hurry(); },
    leave() { waiting.delete(entry); hurry(); },
  };
}

/** A page of unknown size gives its size with its first part. */
function next(): Waiting | undefined {
  const rank = ({ first, read }: Waiting) => (first ? -2 : read.size ?? -1);
  return [...waiting].reduce<Waiting | undefined>((best, one) => (best && rank(best) <= rank(one) ? best : one), undefined);
}

async function work(): Promise<void> {
  if (working) return;
  working = true;
  const stop = watchPerson();
  await textDrawn();
  for (let page = next(); page; page = next()) {
    try {
      if (page.read.html === null && !page.read.tooLong) {
        await page.read.more();
        continue;
      }
      if (!page.first && !(await quiet())) continue;
      const { html } = page.read;
      if (html === null && !page.read.tooLong) continue;
      if (!waiting.delete(page)) continue;
      await page.show(html);
    } catch (error) {
      if (waiting.delete(page)) page.fail(error);
    }
  }
  stop();
  working = false;
}

function textDrawn(): Promise<void> {
  if (document.hidden) return Promise.resolve();
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
}

/** False when the order of the pages changed during the wait. */
async function quiet(): Promise<boolean> {
  for (;;) {
    const left = busyAt + QUIET_MS - performance.now();
    if (left <= 0) return true;
    const waited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), left);
      hurry = () => { clearTimeout(timer); resolve(false); };
    });
    hurry = () => {};
    if (!waited) return false;
  }
}

function watchPerson(): () => void {
  const act = () => { busyAt = performance.now(); };
  // A conversation scrolls by itself while an answer arrives, so only a scroll that moves a page counts.
  const scroll = ({ target }: Event) => {
    if ([...waiting].some(({ element }) => { const place = element(); return place && (target as Node).contains(place); })) act();
  };
  const types = ["keydown", "input", "pointerdown", "pointerup", "wheel", "touchmove"];
  const how = { capture: true, passive: true };
  for (const type of types) addEventListener(type, act, how);
  addEventListener("scroll", scroll, how);
  return () => {
    for (const type of types) removeEventListener(type, act, how);
    removeEventListener("scroll", scroll, how);
  };
}
