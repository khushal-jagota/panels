import { eitherName } from "../../../server/shared/renamedHeaders";
import { mediaSizeOf } from "./mediaFrame";
import type { LinkedMedia } from "./conversation/view/contracts";
import { clientFetch } from "./clientIdentity";
import { isManagedFile, targetFromHref } from "./filePreview";
import { readManagedFile } from "./managedFileRead";
import { REQUEST_LIMIT_MS } from "./requestLimit/config";
import { signalWithLimit } from "./requestLimit/limit";

export const messageMedia = Symbol("message media");
export type MessageMedia = () => LinkedMedia | undefined;

export function chatMediaPreviewHref(href: string): string | null {
  const target = targetFromHref(href);
  if (target.kind === "external-link") return null;
  const path = new URL(href, window.location.href).pathname;
  return isManagedFile(target)
    ? path.replace(/^\/files\//, "/files/chat-previews/")
    : path + "/chat-preview";
}

export async function readLinkedMedia(href: string, signal: AbortSignal): Promise<LinkedMedia[string]> {
  const response = await clientFetch(href, { method: "HEAD", redirect: "error", signal });
  if (!response.ok) return null;
  const type = response.headers.get("content-type")?.split("/")[0];
  if (type !== "image" && type !== "video") return null;
  const size = mediaSizeOf({
    width: Number(response.headers.get("x-media-width")),
    height: Number(response.headers.get("x-media-height")),
  });
  return { kind: type, ...size };
}

/**
 * The server sends an SVG from chat only as a download, so the app builds the picture. It is a
 * data address because a script in it can never run on the Regular Staff origin.
 */
export async function readSvgPicture(href: string, signal: AbortSignal): Promise<string> {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await readManagedFile(href, signal))}`;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}

type Preview = { blob: Blob; duration: number };
const ahead = new Map<string, Preview>();

export function forgetPreviews(): void {
  ahead.clear();
}

/** Only completed copies survive the move to the next card. */
export async function preparePreviews(hrefs: string[], signal: AbortSignal): Promise<void> {
  ahead.clear();
  let bytes = 0;
  // The home can make two copies at once. Stop after the first half megabyte.
  for (let at = 0; at < hrefs.length; at += 2) {
    if (signal.aborted || document.hidden || bytes >= 512 * 1024) return;
    await Promise.all(hrefs.slice(at, at + 2).map(async href => {
      const copy = await readChatMediaPreview(href, signal, undefined, "low").catch(() => null);
      if (copy && !signal.aborted) {
        bytes += copy.blob.size;
        ahead.set(href, copy);
      }
    }));
  }
}

/** Only a visible strip waits for a missing file to arrive. Designs and reads ahead try once. */
export async function readChatMediaPreview(href: string, signal: AbortSignal, visible?: () => boolean, priority: RequestPriority = "auto") {
  const prepared = ahead.get(href);
  if (prepared) {
    ahead.delete(href);
    return prepared;
  }
  let wait = 500;
  while (!signal.aborted) {
    if (!visible || visible()) {
      const response = await fetch(href, { signal: signalWithLimit(REQUEST_LIMIT_MS, signal), redirect: "error", priority });
      const preview = eitherName(name => response.headers.get(name), "x-regular-staff-chat-preview");
      if (response.ok && preview === "ready") {
        const duration = Number(eitherName(name => response.headers.get(name), "x-regular-staff-video-duration"));
        return { blob: await response.blob(), duration };
      }
      void response.body?.cancel().catch(() => undefined);
      if (!visible || response.status !== 404 || preview !== "missing") return null;
    }
    await delay(wait, signal);
    wait = Math.min(wait * 2, 8000);
  }
  return null;
}
