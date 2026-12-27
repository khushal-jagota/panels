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
 * data address because a script in it can never run on the Panels origin.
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

export async function readChatMediaPreview(href: string, signal: AbortSignal, visible: () => boolean) {
  let wait = 500;
  while (!signal.aborted) {
    if (visible()) {
      const response = await fetch(href, { signal: signalWithLimit(REQUEST_LIMIT_MS, signal), redirect: "error" });
      const preview = response.headers.get("x-panels-chat-preview");
      if (response.ok && preview === "ready") {
        const duration = Number(response.headers.get("x-panels-video-duration"));
        return { blob: await response.blob(), duration };
      }
      void response.body?.cancel().catch(() => undefined);
      if (response.status !== 404 || preview !== "missing") return null;
    }
    await delay(wait, signal);
    wait = Math.min(wait * 2, 8000);
  }
  return null;
}
