let goingBack = false;

export const stepsBack = (): boolean => goingBack;

/** Run `change`, which shows an earlier step. The steps then move to the right. */
export function goBack(change: () => void): void {
  goingBack = true;
  change();
  // Svelte starts both transitions in microtasks, before this timer.
  setTimeout(() => { goingBack = false; });
}
