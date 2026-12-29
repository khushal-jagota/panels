/* Khushal chose that every spinner in the app turns in step. */
export const SPIN_KEYFRAMES = "regular-staff-spin";

function spins(element: Element): Animation[] {
  return element.getAnimations().filter((animation) => (animation as CSSAnimation).animationName === SPIN_KEYFRAMES);
}

export function alignSpin(element: Element): void {
  for (const animation of spins(element)) animation.startTime = 0;
}

export function pauseSpin(element: Element): void {
  for (const animation of spins(element)) animation.pause();
}

export function keepSpinnersInStep(target: Document): void {
  target.addEventListener("animationstart", (event) => {
    if (event.animationName === SPIN_KEYFRAMES && event.target instanceof Element) alignSpin(event.target);
  });
}
