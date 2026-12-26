import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
import scene from "./storybook/scene.js";

/** The width rests when it did not change for this long. */
const WIDTH_REST_MS = 120;

export function printScene(art: HTMLElement, character: AvatarCharacter | undefined) {
  let w = 0, h = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;
  function draw() {
    clearTimeout(rest);
    art.innerHTML = character && w && h ? scene(w, h, character, !!art.closest("[data-stacked]")) : "";
    // A held picture keeps its right end in place and fills a card that grows.
    art.firstElementChild?.setAttribute("preserveAspectRatio", "xMaxYMax slice");
  }

  // Each width has its own picture, and drawing them all on each step of a drag is too slow.
  const size = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    const nextWidth = Math.round(width), nextHeight = Math.round(height);
    if (nextWidth === w && nextHeight === h) return;
    const hold = art.firstChild !== null && w > 0 && nextWidth > 0 && nextHeight === h;
    w = nextWidth;
    h = nextHeight;
    clearTimeout(rest);
    if (hold) rest = setTimeout(draw, WIDTH_REST_MS);
    else draw();
  });
  size.observe(art);
  return {
    update(next: AvatarCharacter | undefined) {
      character = next;
      draw();
    },
    destroy() {
      clearTimeout(rest);
      size.disconnect();
    },
  };
}
