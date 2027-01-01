/// <reference types="svelte" />
/// <reference types="vite/client" />

interface PlannerDebug {
  sseOpens: number;
  sseReconciliations: number;
  flushes: number;
}

interface Window {
  __plannerDebug: PlannerDebug;
  /** The card that a command of Regular Staff draws. A browser of a person never has it. */
  regularStaffMessagePicture?: { text: string; review: boolean };
  regularStaffCardPicture?: { title: string; label: string; card: import("./lib/proposalCard/layout").ProposalCard };
}
