import { feltLook, loadFelt, movingCanvasPixels, TILT_ROOM } from "../src/lib/avatars/felt";
import { followPointer, registerAvatar, repaint, type AvatarMotion } from "../src/lib/avatars/motion";
import type { Avatar } from "../../server/managers/logic/avatar";

/** The holder has the size of the character. The canvas inside it is larger, so that a tilted hat is not cut. */
export function size_canvas(canvas: HTMLCanvasElement, px: number): void {
  canvas.width = canvas.height = movingCanvasPixels(px);
  const size = `${TILT_ROOM * 100}%`;
  Object.assign(canvas.style, { position: "absolute", inset: `${(1 - TILT_ROOM) * 50}%`, width: size, height: size });
}
/** Shows one character that looks at the pointer. If it does not load, its place stays empty. */
export function felt_face(canvas: HTMLCanvasElement, avatar: Avatar, colour: string, px: number): AvatarMotion {
  size_canvas(canvas, px);
  const face = registerAvatar(canvas, px, "hero", feltLook(avatar, colour));
  loadFelt(avatar.character).then(() => repaint(face), () => {});
  followPointer(face, document.documentElement);
  return face;
}
