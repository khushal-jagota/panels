import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
import scene from "./storybook/scene.js";

export function printScene(art: HTMLElement, character: AvatarCharacter | undefined) {
  function draw() {
    const w = art.clientWidth, h = art.clientHeight;
    art.innerHTML = character && w && h ? scene(w, h, character, !!art.closest("[data-stacked]")) : "";
  }

  const size = new ResizeObserver(draw);
  size.observe(art);
  return {
    update(next: AvatarCharacter | undefined) {
      character = next;
      draw();
    },
    destroy() {
      size.disconnect();
    },
  };
}
