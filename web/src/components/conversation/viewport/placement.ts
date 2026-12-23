/**
 * A new send does not show an unplaced thread with history, because the thread would show
 * wherever it happens to stand.
 */
export function transcriptHidden(state: { placementReady: boolean; entryPhase: string | null; newOutgoing: boolean; history: boolean }): boolean {
  if (state.newOutgoing && !state.history) return false;
  return !state.placementReady || state.entryPhase !== null && ['loading', 'placing', 'error'].includes(state.entryPhase);
}
export function presentationReady(element: Element): boolean {
  const busySelector = '[aria-busy="true"], [data-markdown-rendering]';
  const dormantSelector = '[data-visible-content-state="released"], [data-visible-content-state="retained"]';
  if (element.matches(busySelector) && element.closest(dormantSelector) === null) return false;
  return [...element.querySelectorAll(busySelector)].every(node => node.closest(dormantSelector) !== null);
}
export function streamArrivalBudget(textChanged: boolean, wasFollowing: boolean, before: number, after: number): number {
  return textChanged && wasFollowing ? Math.max(0, after - before) : 0;
}
export function streamTravelFits(distance: number, remainingArrivalPixels: number): boolean {
  return distance >= 0.5 && remainingArrivalPixels >= 0.5 && distance <= remainingArrivalPixels + 1;
}

import type { ViewReaderAnchor } from '../../../lib/conversation/view/anchorContracts';
import type { MarkdownTargetDemand } from '../../../lib/markdown/presentationContracts';
export type TextRestorationPlacement = {
  readonly reader: object | null;
  readonly anchor: ViewReaderAnchor;
  readonly attempt: number;
  demand: MarkdownTargetDemand | null;
  unsubscribe: (() => void) | null;
};

export function releaseTextRestoration(operation: TextRestorationPlacement | null): void {
  operation?.unsubscribe?.();
  operation?.demand?.release();
  if (operation) { operation.unsubscribe = null; operation.demand = null; }
}

export type LatestPlacementIntent<Reader> = {
  reader: Reader | null;
  generation: number;
  gesture: number;
  cause: 'latest' | 'restoration-fallback';
  attempt: number | null;
  controller: AbortController | null;
  admitted: boolean;
  focusButton: HTMLButtonElement | null;
};
