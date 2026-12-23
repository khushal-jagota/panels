import type { ViewMessageReceipt } from '../../shared/conversationView.ts';
export type * from '../../shared/conversationView.ts';
export {
  CONVERSATION_VIEW_LENSES,
  VIEW_PROTOCOL_VERSION,
  VIEW_PROJECTION_VERSION,
} from '../../shared/conversationView.ts';

export type HistoryMessageRows = Record<string, ViewMessageReceipt['fate'] | 'agent_message'>;
