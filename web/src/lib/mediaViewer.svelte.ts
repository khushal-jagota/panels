import { mount, unmount } from "svelte";
import type { MediaSize } from "./mediaFrame";
import type { GoingAnswers } from "./htmlAnswers";
import MediaViewer from "../components/MediaViewer.svelte";

export type ViewedMedia = {
  href: string;
  label: string;
  kind: "image" | "video";
  downloadName: string;
  /** An SVG that a message keeps: the app must build the picture (readSvgPicture). */
  chatSvg?: boolean;
};

/** The answers that go to an agent. `going` reads them again, because a page can change them while they are open. */
export type ViewedAnswers = { kind: "answers"; label: string; going: () => GoingAnswers[] };
type ViewedItem = ViewedMedia | ViewedAnswers;

/** A picture or film in a strip. */
export type StripItem = ViewedMedia & {
  size?: MediaSize | null;
  caption?: string;
  /** The place of an attached file in its message. */
  at?: number | null;
  fileName?: string | null;
  outgoing?: boolean;
  /** The upload of this browser that this item draws. */
  sending?: { progress: number | null } | null;
};

/** What the view moves between, and the one that it shows. */
type Viewed = { items: readonly ViewedItem[]; at: number };

/** `drawn` stays true while a closed view fades out. */
export const mediaViewer = $state<{ viewed: Viewed | null; drawn: boolean }>({ viewed: null, drawn: false });

let opener: HTMLElement | null = null;
let host: Element | null = null;
let view: ReturnType<typeof mount> | null = null;

export function openMediaViewer(items: readonly ViewedItem[], at: number, from: HTMLElement | null): void {
  opener = from;
  // It covers the page and not the sidebar beside it. Without a sidebar, the page is the whole window.
  const place = document.querySelector("[data-page-frame]") ?? document.body;
  if (place !== host) {
    if (view) void unmount(view);
    host = place;
    view = mount(MediaViewer, { target: place });
  }
  mediaViewer.viewed = { items, at };
}

export function moveMediaViewer(by: 1 | -1): void {
  const viewed = mediaViewer.viewed;
  if (viewed) viewed.at = (viewed.at + by + viewed.items.length) % viewed.items.length;
}

export function closeMediaViewer(): void {
  if (!mediaViewer.viewed) return;
  mediaViewer.viewed = null;
  const returnTo = opener;
  opener = null;
  if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
}
