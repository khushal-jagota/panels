import { move, release, valueNow, isMoving } from "../motion/engine";
import { FADE_MS } from "./config";
import type { Moved } from "./drag";

export const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The sidebar as a drawer over the page. `data-phone-drawer` says how it stands: absent while it is
 *  closed. `asked` hears a finger that lets go at the other end. */
export function createPhoneSidebar(panel: HTMLElement, scrim: HTMLElement, asked: (open: boolean) => void) {
  let open = false;
  let part = 0;
  let turn = 0;
  const width = () => panel.offsetWidth;
  const stand = (state: "open" | "moves" | null) => {
    for (const node of [panel, scrim]) {
      if (state) node.dataset.phoneDrawer = state;
      else delete node.dataset.phoneDrawer;
    }
  };

  function still(): void {
    turn += 1;
    for (const node of [panel, scrim]) {
      release(node);
      node.getAnimations().forEach((animation) => { if (!(animation instanceof CSSTransition || animation instanceof CSSAnimation)) animation.cancel(); });
      node.style.removeProperty("transform");
      node.style.removeProperty("opacity");
    }
  }

  function rest(): void {
    still();
    part = open ? 1 : 0;
    stand(open ? "open" : null);
  }

  function draw(at: number): void {
    part = at;
    panel.style.transform = `translate3d(${(at - 1) * width()}px, 0, 0)`;
    scrim.style.opacity = String(at);
  }

  function catchNow(): number {
    const at = isMoving(panel) ? 1 + valueNow(panel, "x") / width() : part;
    still();
    stand("moves");
    draw(at);
    return at;
  }

  function go(toOpen: boolean, jumps = false): void {
    if (toOpen === open && !jumps) return;
    finishAt(toOpen, jumps);
  }

  function finishAt(toOpen: boolean, jumps = false): void {
    open = toOpen;
    if (jumps) { rest(); return; }
    const from = catchNow(), to = open ? 1 : 0;
    const mine = turn;
    if (lessMotion()) {
      if (open) draw(1);
      const fades = [panel, scrim].map((node) => node.animate([{ opacity: from }, { opacity: to }], { duration: FADE_MS, fill: "forwards" }).finished);
      void Promise.all(fades).then(() => { if (mine === turn) rest(); }, () => {});
      return;
    }
    const slides = move(panel, { x: (to - 1) * width() }, "move", { from: { x: (from - 1) * width() }, hold: true });
    move(scrim, { opacity: to }, "move", { from: { opacity: from }, hold: true });
    void slides.finished.then(() => { if (mine === turn) rest(); });
  }

  return {
    go,
    /** The finger takes it where it stands, also in the middle of a move. */
    drag(): Moved {
      return {
        reach: width(),
        at: catchNow(),
        draw,
        end(_, toOpen) {
          const before = open;
          finishAt(toOpen);
          if (toOpen !== before) asked(toOpen);
        },
      };
    },
    destroy(): void { open = false; rest(); },
  };
}
