import { isAppProtocol } from "../../../../server/shared/appAddress";
import { canPoint, windowPicture, type WindowPicture } from "./window";

/** The message box that asked for the picture. Without one, the picture gets its own To and note. */
export type PointTarget = { add: (picture: File) => void; focus: () => void };

export const pointing = $state<{ picture: (WindowPicture & { target?: PointTarget }) | null; problem: string }>({ picture: null, problem: "" });

const LIMIT_MS = 15_000;
let pending: AbortController | undefined;
let blocked = () => false;
/** A cover over the app also stops the pointing. */
export function blockPointing(when: () => boolean): void { blocked = when; }

export function cancelPointing(): boolean {
  if (!pending) return false;
  pending.abort();
  pending = undefined;
  return true;
}

export async function point(target?: PointTarget): Promise<void> {
  if (pending || pointing.picture || blocked() || !canPoint()) return;
  const request = pending = new AbortController();
  pointing.problem = "";
  const timer = setTimeout(() => {
    if (pending === request && cancelPointing()) pointing.problem = "The picture took too long. Try again.";
  }, LIMIT_MS);
  try {
    const picture = await windowPicture(request.signal);
    if (pending === request && !blocked()) pointing.picture = { ...picture, target };
  } catch (error) {
    if (pending === request && !(error instanceof DOMException && error.name === "NotAllowedError"))
      pointing.problem = isAppProtocol(location.protocol) ? "Cannot take a picture of this window. Try again." : "Choose this tab to take the picture.";
  } finally {
    clearTimeout(timer);
    if (pending === request) pending = undefined;
  }
}
