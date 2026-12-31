import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "./compactLayout";
import scene from "./storybook/scene.js";
import { RAIL_MAX_WIDTH } from "./workspaceRailInteraction";

const SIDE = 80;
const STACKED = 112;

function standardHeight(height: number): boolean {
  return height === SIDE || height === STACKED;
}

export function printScene(art: HTMLElement, character: AvatarCharacter | undefined) {
  let height = 0;
  const header = art.closest(".identity");
  let prepared = false;
  function draw() {
    prepared = !!header && !matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches && standardHeight(height);
    art.style.width = prepared ? RAIL_MAX_WIDTH + "px" : "";
    if (!character || !height) {
      art.replaceChildren();
      return;
    }
    // Keep both common layouts ready. Replacing the SVG at the crossing stalls the drag.
    if (prepared) {
      art.innerHTML = scene(RAIL_MAX_WIDTH, SIDE, character, false, true) + scene(RAIL_MAX_WIDTH, STACKED, character, true, true);
    } else {
      art.innerHTML = scene(RAIL_MAX_WIDTH, height, character, !!header?.hasAttribute("data-stacked"), true);
    }
    for (const picture of art.querySelectorAll("svg")) {
      picture.setAttribute("preserveAspectRatio", "xMaxYMax slice");
      if (prepared) picture.style.height = picture.getAttribute("height") + "px";
    }
  }

  const size = new ResizeObserver(([entry]) => {
    const next = Math.round(entry.contentRect.height);
    if (next === height) return;
    height = next;
    if (!prepared || !standardHeight(height)) draw();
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
