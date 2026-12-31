/** Live HTML that a person opened from its place. The page shows over the file viewer and stays
 *  in its place in the document, so it does not load again and what the person did in it stays. */
import type { Snippet } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { previewHashHref, targetFromHref, isManagedFile, conversationFileTarget, type LivePageTarget, type ViewerTarget } from "../filePreview";

export type OpenPage = {
  target: ViewerTarget;
  source?: () => string | undefined;
  enter: (slot: HTMLElement, openInApp: (url: URL) => void) => void;
  leave: (slot: HTMLElement) => void;
  refresh: () => void;
  /** What stands under the page in the viewer. */
  bar?: Snippet;
};

const pages = new SvelteMap<string, OpenPage>();
export const openPage = (target: ViewerTarget): OpenPage | undefined => pages.get(previewHashHref(target));
/** An address names HTML without a file only while its place is on the screen. */
export const livePageTarget = (id: string | null): LivePageTarget | null => {
  const target = id && pages.get(previewHashHref({ kind: "live-page", id, name: "" }))?.target;
  return target && target.kind === "live-page" ? target : null;
};

let count = 0;
/** What the viewer shows for this HTML: its file, or the page alone when it has none. */
export function pageTarget(address: string, name: string): ViewerTarget {
  const file = address ? targetFromHref(address) : null;
  if (file && isManagedFile(file)) return file;
  const fileName = `${name.replace(/[/\\\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) || "HTML"}.html`;
  const copy = address && !address.startsWith("data:") ? conversationFileTarget(address, fileName) : null;
  return copy ? { ...copy, fileName } : { kind: "live-page", id: String(count += 1), name: name || "HTML" };
}

const presses = new WeakMap<Event, ViewerTarget>();
/** The page around the button takes the press, as it takes a press on a link to a file. */
export function pressOpensPage(event: Event, page: OpenPage): void {
  pages.set(previewHashHref(page.target), page);
  presses.set(event, page.target);
}
export const pageOfPress = (event: Event): ViewerTarget | null => presses.get(event) ?? null;
export function forgetPage(page: OpenPage): void {
  const key = previewHashHref(page.target);
  if (pages.get(key) === page) pages.delete(key);
}
