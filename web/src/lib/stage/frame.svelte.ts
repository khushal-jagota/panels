import { untrack, type Snippet } from "svelte";
import { createSubscriber, MediaQuery } from "svelte/reactivity";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "../compactLayout";
import type { PageMenuEntry } from "../pageHeader/contracts";

/** Read when a component starts, never at import. */
export function isDesktopWindow(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-desktop-window");
}

const compactLayout = new MediaQuery(COMPACT_LAYOUT_MEDIA_QUERY, false);
export const wideLayout = { get current(): boolean { return !compactLayout.current; } };

const windowMark = createSubscriber((update) => {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributeFilter: ["data-window-inactive"] });
  return () => observer.disconnect();
});
/** Another app has the focus. The native window marks the page root. The top lines carry a
 *  mark of their own, with its own name: a rule from the root's mark to all that stands in a line
 *  restyles the whole page. */
export const windowInactive = { get current(): boolean {
  windowMark();
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-window-inactive");
} };

export const stageSidebar = $state({ hidden: false });

export function toggleStageSidebar(): void {
  stageSidebar.hidden = !stageSidebar.hidden;
}

/** The color of the open package in Settings, which has no Manager of its own. */
export const stagePackageColour = $state<{ current: string | null }>({ current: null });

type Lifted = { id: number; snippet: Snippet };
let nextLiftId = 0;
const topLines = $state<Lifted[]>([]);

export function liftTopLine(line: Snippet): () => void {
  const id = nextLiftId++;
  // Untracked, so a page that lifts from an effect does not depend on the list.
  untrack(() => topLines.push({ id, snippet: line }));
  // The new page's own title is in view. StageTopLine finds it only on the next frame.
  stageTopLineName.titleGone = false;
  return () => untrack(() => {
    const index = topLines.findIndex(entry => entry.id === id);
    if (index >= 0) topLines.splice(index, 1);
  });
}

export function shownTopLine(): Snippet | null {
  return topLines.at(-1)?.snippet ?? null;
}

export const stageTopLineName = $state({ text: "", titleGone: false });

export const stageConversation = $state<{ opened: boolean; options: PageMenuEntry[] }>({ opened: false, options: [] });

export function stageTopLineNameShown(): boolean {
  return !!stageTopLineName.text && (stageTopLineName.titleGone || stageConversation.opened);
}

export type StageDrawer = "settled" | "usage" | "settings";
