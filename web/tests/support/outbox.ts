import { MessageQueue } from "../../src/lib/outbox/messages";
import type { SentMessage } from "../../src/lib/conversation/sentMessages/fate";

export function saveSentMessages(key: string, messages: SentMessage[]): Promise<boolean> {
  return new MessageQueue(key, () => {}).save(() => messages);
}
export function recallSentMessages(key: string): Promise<SentMessage[]> {
  return new MessageQueue(key, () => {}).load();
}
