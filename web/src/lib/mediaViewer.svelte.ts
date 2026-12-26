import { mount, unmount } from "svelte";
import type { MediaSize } from "./mediaFrame";
import MediaViewer from "../components/MediaViewer.svelte";

export type ViewedMedia = {
  href: string;
  label: string;
  kind: "image" | "video";
  downloadName: string;
  /** An SVG that a message keeps: the app must build the picture (readSvgPicture). */
  chatSvg?: boolean;
};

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

/** The pictures and videos that the view moves between, and the one that it shows. */
type Viewed = { items: readonly ViewedMedia[]; at: number };

export const mediaViewer = $state<{ viewed: Viewed | null }>({ viewed: null });

let opener: HTMLElement | null = null;
let host: Element | null = null;
let view: ReturnType<typeof mount> | null = null;

export function openMediaViewer(items: readonly ViewedMedia[], at: number, from: HTMLElement | null): void {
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
  if (returnTo?.isConnected) returnTo.focus();
}
