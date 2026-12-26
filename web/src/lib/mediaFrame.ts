export type MediaSize = { width: number; height: number };

/** The server accepts whole sides up to 100000 only, so this client limit must match it. */
const MEDIA_SIZE_LIMIT = 100_000;
const side = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MEDIA_SIZE_LIMIT;

export function mediaSizeOf(piece: { width?: number; height?: number }): MediaSize | null {
  const { width, height } = piece;
  return side(width) && side(height) ? { width, height } : null;
}

export function mediaFrame(size: MediaSize | null): { kind: "sized" | "fixed"; style: string | undefined } {
  return size
    ? { kind: "sized", style: `--media-w: ${size.width}px; --media-ratio: ${size.width} / ${size.height}` }
    : { kind: "fixed", style: undefined };
}

/** Hide a picture or video until it can be drawn, then let the CSS fade it in.
 *  An element that already loaded, or failed, shows at once. `shown` hears it once, unless it failed. */
export function revealWhenLoaded(element: HTMLImageElement | HTMLVideoElement, shown?: (element: HTMLImageElement | HTMLVideoElement) => void) {
  const ready = element instanceof HTMLImageElement
    ? () => element.complete
    : () => element.readyState >= HTMLMediaElement.HAVE_METADATA || element.error !== null;
  const show = (event?: Event) => {
    if (element.dataset.mediaLoaded !== undefined) return;
    element.dataset.mediaLoaded = "";
    if (event?.type !== "error") shown?.(element);
  };
  element.dataset.mediaReveal = "";
  if (ready()) show();
  const events = element instanceof HTMLImageElement ? ["load", "error"] : ["loadedmetadata", "loadeddata", "error"];
  for (const name of events) element.addEventListener(name, show);
  return {
    destroy() { for (const name of events) element.removeEventListener(name, show); }
  };
}

/** The width and height of a picture or video file, as this browser shows it. EXIF
 *  orientation and video rotation are already applied, so a phone portrait reads as
 *  portrait. Anything that cannot be read has no size. */
export async function measureLocalMedia(url: string, kind: "image" | "video"): Promise<MediaSize | null> {
  try {
    if (kind === "image") {
      const image = new Image();
      const loaded = new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("unreadable picture"));
      });
      image.src = url;
      await loaded;
      return mediaSizeOf({ width: image.naturalWidth, height: image.naturalHeight });
    }
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const loaded = new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("unreadable video"));
    });
    video.src = url;
    await loaded;
    const size = mediaSizeOf({ width: video.videoWidth, height: video.videoHeight });
    video.removeAttribute("src");
    video.load();
    return size;
  } catch {
    return null;
  }
}
