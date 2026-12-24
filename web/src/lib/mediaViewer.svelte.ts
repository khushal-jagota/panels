import { mount } from "svelte";
import MediaViewer from "../components/MediaViewer.svelte";

export type ViewedMedia = {
  href: string;
  label: string;
  kind: "image" | "video";
  downloadName: string;
  /** An SVG that a message keeps: the app must build the picture (readSvgPicture). */
  chatSvg?: boolean;
};

/** The pictures and videos that the view moves between, and the one that it shows. */
type Viewed = { items: readonly ViewedMedia[]; at: number };

export const mediaViewer = $state<{ viewed: Viewed | null }>({ viewed: null });

let opener: HTMLElement | null = null;
let mounted = false;

export function openMediaViewer(items: readonly ViewedMedia[], at: number, from: HTMLElement | null): void {
  opener = from;
  if (!mounted) {
    mounted = true;
    mount(MediaViewer, { target: document.body });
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
