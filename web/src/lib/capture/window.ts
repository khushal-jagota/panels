import { isAppProtocol } from "../../../../server/shared/appAddress";
import { desktopBridge } from "../../desktop/bridge";
import { POPOVER_EXIT_MS } from "../motion/timings";
import type { Box } from "./picture";

type CropAPI = { fromElement(element: Element): Promise<unknown> };
const cropAPI = () => (window as Window & { CropTarget?: CropAPI }).CropTarget;

/** An older desktop app and some browsers cannot take a picture. */
export function canPoint(): boolean {
  // A sandboxed frame can expose the API even when the browser blocks capture.
  const policy = (document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy;
  if (policy && !policy.allowsFeature("display-capture")) return false;
  return isAppProtocol(location.protocol) ? !!desktopBridge()?.capturePreview
    : !!(cropAPI() && navigator.mediaDevices?.getDisplayMedia);
}

const FRAME_WAIT_MS = 400;

/** One pixel that nobody can see changes in each frame. */
function keepPainting(): () => void {
  const pixel = document.createElement("div");
  pixel.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:.01;pointer-events:none";
  document.body.append(pixel);
  let frame = 0, count = 0;
  const paint = () => {
    pixel.style.background = ++count % 2 ? "#000" : "#fff";
    frame = requestAnimationFrame(paint);
  };
  paint();
  return () => { cancelAnimationFrame(frame); pixel.remove(); };
}

/** Only a crop of this tab is usable. cropTo rejects another window, tab or display.
 * Do not read even one video frame until the browser has enforced that boundary. */
async function captureTab(signal: AbortSignal): Promise<string> {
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
    // The browser can return from its chooser after the wait ended.
    signal.throwIfAborted();
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo(target: unknown): Promise<void> };
    if (track.getSettings().displaySurface !== "browser" || !track.cropTo) throw new Error();
    const target = await cropAPI()!.fromElement(document.body);
    signal.throwIfAborted();
    await track.cropTo(target);
    signal.throwIfAborted();
    video.muted = true;
    // A tab where nothing moves sends no frame at all.
    const still = keepPainting();
    try {
      // Chrome sometimes gives a video no frame, even while the tab changes. The next try gets one.
      for (let playing = false; !playing;) {
        signal.throwIfAborted();
        video.srcObject = null;
        video.srcObject = stream;
        playing = await Promise.race([
          video.play().then(() => true),
          new Promise<false>(resolve => setTimeout(resolve, FRAME_WAIT_MS, false)),
        ]);
      }
    } finally { still(); }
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

/** The open preview, in the pixels of a picture of the window. Round inward so that the page around it stays out. */
function previewRegion(scale: number, width: number, height: number): Box | undefined {
  const slot = viewers.at(-1);
  if (!slot?.isConnected) return;
  const rect = slot.getBoundingClientRect();
  const x = Math.ceil(Math.max(0, rect.left) * scale), y = Math.ceil(Math.max(0, rect.top) * scale);
  const w = Math.floor(Math.min(width, rect.right * scale)) - x, h = Math.floor(Math.min(height, rect.bottom * scale)) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : undefined;
}

export type WindowPicture = { src: string; region?: Box; from: Box };

export async function windowPicture(signal: AbortSignal): Promise<WindowPicture> {
  // The + menu is on its way out.
  const menu = document.querySelector<HTMLElement>(".chat-add-menu");
  if (menu) menu.style.visibility = "hidden";
  let src: string, width = innerWidth, height = innerHeight;
  if (!isAppProtocol(location.protocol)) src = await captureTab(signal);
  else {
    // Electron reads the last painted frame.
    if (menu) await new Promise<void>(resolve => setTimeout(resolve, POPOVER_EXIT_MS));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    signal.throwIfAborted();
    // The size of a zoomed page is rounded, and the app refuses a rectangle past the window.
    width -= 1;
    height -= 1;
    src = await desktopBridge().capturePreview!({ x: 0, y: 0, width, height });
  }
  signal.throwIfAborted();
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth, naturalHeight } = image;
  return { src, region: previewRegion(naturalWidth / width, naturalWidth, naturalHeight), from: { x: 0, y: 0, w: width, h: height } };
}

const viewers: HTMLElement[] = [];
/** A mark inside an open preview sends the preview alone. */
export function showViewer(slot: HTMLElement): () => void {
  viewers.push(slot);
  return () => { viewers.splice(viewers.indexOf(slot), 1); };
}
