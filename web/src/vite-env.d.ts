/// <reference types="svelte" />
/// <reference types="vite/client" />

interface PlannerDebug {
  sseOpens: number;
  sseReconciliations: number;
  flushes: number;
}

interface Window {
  __plannerDebug: PlannerDebug;
  /** The card that a command of Panels draws. A browser of a person never has it. */
  panelsCardPicture?: { title: string; label: string; card: import("./lib/proposalCard/layout").ProposalCard };
}

interface Element {
  /** Moves an element and keeps its state, such as the page in a frame. Some browsers and TypeScript do not have it yet. */
  moveBefore(node: Node, child: Node | null): void;
}
