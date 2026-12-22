import { partName, type MessagePart } from "./sentMessages/parts";

export const MACHINE_WAITING_REASON = Symbol("conversation-machine-waiting-reason");
export type MachineWaitingReason = () => string | null;

export function queuedMessageLabel(content: readonly MessagePart[]): string {
  return content.map(partName).filter(Boolean).join(" · ");
}
