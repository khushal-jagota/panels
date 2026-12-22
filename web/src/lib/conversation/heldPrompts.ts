/** Words for messages the server holds for a busy agent. Which messages those are, and in
 *  what order, is the sent-message ledger's (sentMessages/). */
import { partName, type MessagePart } from "./sentMessages/parts";

/** Context: why this conversation's queued messages wait for its machine, such as
 *  "Waiting for Mac 1", or null while the machine is present. */
export const MACHINE_WAITING_REASON = Symbol("conversation-machine-waiting-reason");
export type MachineWaitingReason = () => string | null;

/** Include each filename even when the message has a caption. */
export function queuedMessageLabel(content: readonly MessagePart[]): string {
  return content.map(partName).filter(Boolean).join(" · ");
}
