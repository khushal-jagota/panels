export const messageArrival = Symbol("message arrival");
export const PART_LANDING_STEP_MS = 350;

/** The messages that came while the conversation was open and that are not drawn yet. */
export type MessageArrival = {
  /** True once for a message that must land part by part. */
  take(rowKey: string): boolean;
};
