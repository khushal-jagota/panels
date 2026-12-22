import { mount } from "svelte";
import MediaViewer from "../components/MediaViewer.svelte";

export type ViewedMedia = { href: string; label: string; kind: "image" | "video"; downloadName: string };

export const mediaViewer = $state<{ item: ViewedMedia | null }>({ item: null });

let opener: HTMLElement | null = null;
let mounted = false;

export function openMediaViewer(item: ViewedMedia, from: HTMLElement | null): void {
  opener = from;
  if (!mounted) {
    mounted = true;
    mount(MediaViewer, { target: document.body });
  }
  mediaViewer.item = item;
}

export function closeMediaViewer(): void {
  if (!mediaViewer.item) return;
  mediaViewer.item = null;
  const returnTo = opener;
  opener = null;
  if (returnTo?.isConnected) returnTo.focus();
}
