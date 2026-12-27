import { canvasPixels, feltLook, loadFelt } from "../src/lib/avatars/felt";
import { followPointer, registerAvatar, repaint, type AvatarMotion } from "../src/lib/avatars/motion";
import type { Avatar } from "../../server/managers/logic/avatar";

/** Shows one character that looks at the pointer. If it does not load, its place stays empty. */
export function felt_face(canvas: HTMLCanvasElement, avatar: Avatar, colour: string, px: number): AvatarMotion {
  canvas.width = canvas.height = canvasPixels(px);
  const face = registerAvatar(canvas, px, "hero", feltLook(avatar, colour));
  loadFelt(avatar.character).then(() => repaint(face), () => {});
  followPointer(face, document.documentElement);
  return face;
}
