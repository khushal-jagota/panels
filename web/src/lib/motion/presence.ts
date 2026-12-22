import type { TransitionConfig } from "svelte/transition";
import { isMoving, move, release, type MotionValues } from "./engine";
import type { TimingName } from "./timings";

export const SHEET_AWAY: MotionValues = { opacity: 0, y: -6, scale: 0.985 };
export const POP_AWAY: MotionValues = { opacity: 0, y: 4 };

function rest(away: MotionValues): MotionValues {
  const values: MotionValues = {};
  for (const key of Object.keys(away) as (keyof MotionValues)[]) values[key] = key === "x" || key === "y" ? 0 : 1;
  return values;
}

/* Svelte reuses what a transition returns when the element comes back halfway, so each returns a
 * function Svelte calls on every run. */

export function arrive(node: Element, { from = POP_AWAY, timing = "move", delay = 0 }: { from?: MotionValues; timing?: TimingName; delay?: number } = {}): () => TransitionConfig {
  return () => ({ duration: move(node, rest(from), timing, { from: isMoving(node) ? undefined : from, delay }).duration });
}

export function leave(node: Element, { to = POP_AWAY, timing = "state" }: { to?: MotionValues; timing?: TimingName } = {}): () => TransitionConfig {
  return () => ({ duration: move(node, to, timing, { hold: true }).duration });
}

const closing = new WeakMap<HTMLDialogElement, number>();

export function openDialog(dialog: HTMLDialogElement, { away = SHEET_AWAY, modal = true }: { away?: MotionValues; modal?: boolean } = {}): void {
  const turning = closing.has(dialog);
  stopClosing(dialog);
  if (!dialog.open) {
    if (modal) dialog.showModal();
    else dialog.show();
  }
  move(dialog, rest(away), "move", turning ? {} : { from: away });
  move(dialog, { opacity: 1 }, "move", turning ? { pseudoElement: "::backdrop" } : { pseudoElement: "::backdrop", from: { opacity: 0 } });
}

/** A closing dialog takes no more input: no click, no key and no second Escape reaches it, so
 *  its action cannot run twice while it leaves. */
function refuseCancel(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function stopClosing(dialog: HTMLDialogElement): void {
  closing.delete(dialog);
  dialog.inert = false;
  dialog.removeEventListener("cancel", refuseCancel, { capture: true });
}

export function closeDialog(dialog: HTMLDialogElement, { away = SHEET_AWAY }: { away?: MotionValues } = {}): Promise<boolean> {
  if (!dialog.open) return Promise.resolve(true);
  const turn = (closing.get(dialog) ?? 0) + 1;
  closing.set(dialog, turn);
  dialog.inert = true;
  dialog.addEventListener("cancel", refuseCancel, { capture: true });
  move(dialog, { opacity: 0 }, "move", { pseudoElement: "::backdrop", hold: true });
  return move(dialog, away, "move", { hold: true }).finished.then(() => {
    if (closing.get(dialog) !== turn) return false;
    dropDialog(dialog);
    return true;
  });
}

export function dropDialog(dialog: HTMLDialogElement): void {
  stopClosing(dialog);
  dialog.close();
  release(dialog);
}

export function dialogClosing(dialog: HTMLDialogElement): boolean {
  return closing.has(dialog);
}
