import { isAppProtocol } from "../../../../server/shared/appAddress";
import { POPOVER_EXIT_MS } from "../motion/timings";
import { desktopBridge } from "../../desktop/bridge";

type CropAPI = { fromElement(element: Element): Promise<unknown> };
const cropAPI = () => (window as Window & { CropTarget?: CropAPI }).CropTarget;

export function supportsPreview() {
  return isAppProtocol(location.protocol) ? !!desktopBridge()?.capturePreview
    : !!(cropAPI() && navigator.mediaDevices?.getDisplayMedia);
}

/** Only a crop of this tab is usable. cropTo rejects another window, tab or display.
 * Do not read even one video frame until the browser has enforced that boundary. */
async function captureTab(slot: HTMLElement, signal: AbortSignal): Promise<string> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { cursor: "never" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions);
  const video = document.createElement("video");
  function stop() {
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  }
  signal.addEventListener("abort", stop, { once: true });
  try {
    // The browser can return from its chooser after the preview has closed.
    signal.throwIfAborted();
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo(target: unknown): Promise<void> };
    if (track.getSettings().displaySurface !== "browser" || !track.cropTo) throw new Error();
    const target = await cropAPI()!.fromElement(slot);
    signal.throwIfAborted();
    await track.cropTo(target);
    signal.throwIfAborted();
    video.muted = true;
    video.srcObject = stream;
    // A still tab can stop producing frames before play() has received its first one.
    // Ask for fresh frames only on the already cropped track.
    await track.applyConstraints({ frameRate: { min: 5 } });
    signal.throwIfAborted();
    await video.play();
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    if (!canvas.width || !canvas.height) throw new Error();
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return canvas.toDataURL();
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

export async function previewPicture(slot: HTMLElement, signal: AbortSignal) {
  // Hide the closing Add popover before asking for a picture.
  const menu = document.querySelector<HTMLElement>(".chat-add-menu:has([data-point-preview])");
  if (menu) menu.style.visibility = "hidden";
  if (!isAppProtocol(location.protocol)) return captureTab(slot, signal);
  // Electron reads the last painted frame.
  if (menu) await new Promise<void>(resolve => setTimeout(resolve, POPOVER_EXIT_MS));
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  signal.throwIfAborted();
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
