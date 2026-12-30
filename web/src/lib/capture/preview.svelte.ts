import { POPOVER_EXIT_MS } from "../motion/timings";
import { desktopBridge } from "../../desktop/bridge";

type CropAPI = { fromElement(element: Element): Promise<unknown> };
const cropAPI = () => (window as Window & { CropTarget?: CropAPI }).CropTarget;

export function supportsPreview() {
  return location.protocol === "panels:" ? !!desktopBridge()?.capturePreview
    : !!(cropAPI() && navigator.mediaDevices?.getDisplayMedia);
}

/** Only a crop of this tab is usable. cropTo rejects another window, tab or display.
 * Do not read even one video frame until the browser has enforced that boundary. */
async function captureTab(slot: HTMLElement): Promise<string> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { cursor: "never" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions);
  try {
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo(target: unknown): Promise<void> };
    if (track.getSettings().displaySurface !== "browser" || !track.cropTo) throw new Error();
    await track.cropTo(await cropAPI()!.fromElement(slot));
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    if (!canvas.width || !canvas.height) throw new Error();
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return canvas.toDataURL();
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

export async function previewPicture(slot: HTMLElement) {
  if (location.protocol !== "panels:") return captureTab(slot);
  // capturePage reads the last painted frame. Do not copy the closing Add popover.
  const menu = document.querySelector<HTMLElement>(".chat-add-menu:has([data-point-preview])");
  if (menu) {
    menu.style.visibility = "hidden";
    await new Promise<void>(resolve => setTimeout(resolve, POPOVER_EXIT_MS));
  }
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  if (!slot.isConnected) throw new Error("Preview closed.");
  const { x, y, width, height } = slot.getBoundingClientRect();
  return desktopBridge().capturePreview!({ x, y, width, height });
}

type Viewer = { root: HTMLElement; slot: HTMLElement; bar: boolean };
export const preview = $state<{ viewer?: Viewer }>({});
export function showViewer(viewer: Viewer) {
  preview.viewer = viewer;
  return () => { if (preview.viewer?.slot === viewer.slot) preview.viewer = undefined; };
}

export function viewerFor(box: HTMLElement | null) {
  const viewer = preview.viewer;
  if (!box || !viewer || !supportsPreview()) return;
  if (viewer.bar) return viewer.root.querySelector("[data-artifact-bar]")?.contains(box) ? viewer : undefined;
  const page = box.closest(".ticket-page, .manager-page");
  return box.closest(".conversation-layer") && page?.contains(viewer.root) ? viewer : undefined;
}

export function pointShortcut(e: KeyboardEvent) {
  return e.code === "KeyS" && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
}
export function requestPoint() {
  window.dispatchEvent(new Event("point-at-preview"));
}
