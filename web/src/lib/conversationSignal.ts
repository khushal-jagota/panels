/** Independent facts from one exact conversation, supplied by the server. `setting_up` and
 *  `running_command` are Ticket facts beside them, from the server's agent_state: its Worker is
 *  being prepared, or its stage's command runs, often without any conversation. */
export type ConversationSignal = {
  working: boolean;
  message_for_owner: boolean;
  setting_up?: boolean;
  running_command?: boolean;
};

/** Canonical display precedence for the independent facts. */
export function conversationSignalKind(signal:Partial<ConversationSignal> | null | undefined):'message' | 'working' | 'running_command' | 'setting_up' | null {
  return signal?.message_for_owner ? 'message' : signal?.working ? 'working' : signal?.running_command ? 'running_command' : signal?.setting_up ? 'setting_up' : null;
}
