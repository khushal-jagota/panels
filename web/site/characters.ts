import { feltLook, loadFelt, type AvatarRole } from "../src/lib/avatars/felt";
import { registerAvatar, releaseAvatar, repaint, type AvatarMotion } from "../src/lib/avatars/motion";
import scene from "../src/lib/storybook/scene.js";
import type { Avatar } from "../../server/managers/logic/avatar";
import { size_canvas } from "./felt_face";
import { html, type Html } from "./html";

export interface Look { avatar: Avatar; colour: string; }

const canvas = ({ avatar, colour }: Look, px: number, role: AvatarRole) =>
  html`<felt-face><canvas data-felt="${role}" data-character="${avatar.character}" data-eyes="${avatar.eyes}" data-colour="${colour}" data-px="${px}" aria-hidden="true"></canvas></felt-face>`;
export const face = (look: Look, px: number): Html => canvas(look, px, "mini");
/** `zoom` is how much larger than in the app the things in the scene are. */
export function picture(look: Look, px: number, zoom = 1, kind = ""): Html {
  const shade = (step: string) => `var(--${look.colour}-${step})`;
  return html`<span class="pic ${kind}" data-avatar-gaze style="--art-color:${shade("light")};--art-deep:${shade("deep")};--art-ink:${shade("fill")};--paint:${shade("lit")}"><span class="illustration" data-scene="${look.avatar.character}" data-zoom="${zoom}"></span>${canvas(look, px, "hero")}</span>`;
}

const painted = new Map<HTMLCanvasElement, AvatarMotion>();
/** A character that does not load leaves its place empty. */
export async function load_characters(looks: readonly Look[]): Promise<void> {
  const characters = [...new Set(looks.map((look) => look.avatar.character))];
  await Promise.allSettled(characters.map(async (character) => {
    await loadFelt(character);
    for (const motion of painted.values()) repaint(motion);
  }));
}
/** Call this after each change of the page. */
export function paint_characters(): void {
  for (const [element, motion] of painted)
    if (!element.isConnected) {
      releaseAvatar(motion);
      painted.delete(element);
    }
  for (const element of document.querySelectorAll<HTMLCanvasElement>("canvas[data-character]")) {
    if (painted.has(element)) continue;
    const { character, eyes, colour, felt, px } = element.dataset;
    size_canvas(element, Number(px));
    painted.set(element, registerAvatar(element, Number(px), felt as AvatarRole, feltLook({ character, eyes } as Avatar, colour)));
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-scene]")) {
    if (element.firstChild || !element.clientWidth) continue;
    const zoom = Number(element.dataset.zoom);
    element.innerHTML = scene(element.clientWidth / zoom, element.clientHeight / zoom, element.dataset.scene as Avatar["character"], false);
    element.firstElementChild!.setAttribute("preserveAspectRatio", "xMaxYMax slice");
  }
}

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const animate = (element: Element, frames: Keyframe[], duration: number, options: KeyframeAnimationOptions = {}) =>
  element.animate(frames, { easing: "cubic-bezier(.2,.8,.2,1)", ...options, duration: calm.matches ? 0 : duration, delay: calm.matches ? 0 : options.delay });
