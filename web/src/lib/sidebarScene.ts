import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
import scene from "./storybook/scene.js";
import { RAIL_MAX_WIDTH } from "./workspaceRailInteraction";

export function printScene(art: HTMLElement, character: AvatarCharacter | undefined) {
  let h = 0;
  function draw() {
    // One picture serves each width, because the scene moves its stars and hills with the width it gets.
    art.innerHTML = character && h ? scene(RAIL_MAX_WIDTH, h, character, !!art.closest("[data-stacked]"), true) : "";
    // The card shows the right end at full size, and cuts the rest.
    art.firstElementChild?.setAttribute("preserveAspectRatio", "xMaxYMax slice");
  }

  const size = new ResizeObserver(([entry]) => {
    const height = Math.round(entry.contentRect.height);
    if (height === h) return;
    h = height;
    draw();
  });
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
