/** What does not move: it is selected, or its menu is open. app.css ("The key") has the same list. */
export const HELD = '.locked, .dim, .is-selected, [aria-current], :has(> [aria-current]), [aria-pressed="true"], [aria-checked="true"], [aria-selected="true"]:not(.command-row), [aria-haspopup][aria-expanded="true"], .is-open, .stage-place[aria-expanded="true"]';
const PRESSABLE = 'a, button, label, summary, [role="button"], [role="menuitem"], [role="option"], .settled-row, .c2-rest, .identity';
/** A press goes down in --motion-fast (90 ms). It comes up in --timing-move-duration (250 ms). */
const DOWN_MS = 95;
const UP_MS = 250;

/** A tap on a trackpad lasts about 10 ms, so `:active` alone ends before the key moves. This holds
 *  the pressed thing down (`data-key`) until it arrives, and then lets it up. The click never waits. */
export function followKeyPresses(root: Document): void {
  let key: HTMLElement | null = null;
  let pressedAt = 0;
  let timer = 0;
  function letUp(): void {
    const up = key;
    if (!up) return;
    key = null;
    up.dataset.key = 'up';
    setTimeout(() => { if (up.dataset.key === 'up') delete up.dataset.key; }, UP_MS);
  }
  function release(): void {
    const held = key;
    if (!held) return;
    clearTimeout(timer);
    // A page that is busy with the click draws late, so the key also waits for its own move to end.
    timer = window.setTimeout(() => requestAnimationFrame(async () => {
      const moves = held.getAnimations({ subtree: true }).filter((move) => move instanceof CSSTransition && move.transitionProperty === 'translate');
      await Promise.allSettled(moves.map((move) => move.finished));
      if (key === held) letUp();
    }), Math.max(0, DOWN_MS - (performance.now() - pressedAt)));
  }
  root.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button !== 0 || event.ctrlKey || !(event.target instanceof Element)) return;
    clearTimeout(timer);
    letUp();
    const pressed = event.target.closest<HTMLElement>(PRESSABLE);
    // The link or button that fills a row is not the key. The row is.
    const next = pressed?.closest<HTMLElement>('.identity, .settled-row, .disclosure-row') ?? pressed;
    if (!next || next.matches(`:disabled, [aria-disabled="true"], ${HELD}`)) return;
    key = next;
    pressedAt = performance.now();
    next.dataset.key = 'down';
  }, true);
  for (const name of ['pointerup', 'pointercancel', 'dragend']) root.addEventListener(name, release, true);
  window.addEventListener('blur', release);
}
