import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "./compactLayout";
import scene from "./storybook/scene.js";
import { RAIL_MAX_WIDTH } from "./workspaceRailInteraction";

const SIDE = 80;
const STACKED = 112;

function standardHeight(height: number): boolean {
  return height === SIDE || height === STACKED;
}

const pending: (() => void)[] = [];

function whenIdle(work: () => void): void {
  if ("requestIdleCallback" in window) requestIdleCallback(work, { timeout: 100 }); else setTimeout(work, 50);
}
function workOn(): void {
  for (const work of pending.splice(0, 2)) work();
  if (pending.length) whenIdle(workOn);
}

/** Runs the work of two cards in each quiet moment, so that no frame waits for all cards. */
export function inQuietMoment(work: () => void): () => void {
  if (pending.push(work) === 1) whenIdle(workOn);
  return () => {
    const at = pending.indexOf(work);
    if (at >= 0) pending.splice(at, 1);
  };
}

/** Runs the work after the next frame is drawn. */
export function afterNextFrame(work: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const frame = requestAnimationFrame(() => { timer = setTimeout(work); });
  return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
}

export function printScene(art: HTMLElement, { character, shown }: { character: AvatarCharacter | undefined; shown: boolean }) {
  let height = 0;
  const header = art.closest(".identity");
  let prepared = false;
  let drawn = "";
  function draw() {
    // A picture that comes into view keeps its drawing until its height is known.
    if (shown && !height && drawn) return;
    // A hidden picture has no height yet, and almost every card takes one of the common ones.
    prepared = !!header && !matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches && (!shown || standardHeight(height));
    const next = !character || (!prepared && !height) ? "" : prepared ? character : `${character} ${height} ${!!header?.hasAttribute("data-stacked")}`;
    if (next === drawn) return;
    drawn = next;
    art.style.width = prepared ? RAIL_MAX_WIDTH + "px" : "";
    if (!character || !next) {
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
    if (next === height || !shown) return;
    height = next;
    draw();
  });
  size.observe(art);
  return {
    update(next: { character: AvatarCharacter | undefined; shown: boolean }) {
      const showing = next.shown && !shown, changed = next.character !== character;
      ({ character, shown } = next);
      if (showing) {
        // The observer is silent for a size that it saw before, but the drawing can be another one now.
        height = 0;
        size.unobserve(art);
        size.observe(art);
      }
      if (changed) draw();
    },
    destroy() {
      size.disconnect();
    },
  };
}
