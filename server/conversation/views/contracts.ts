import type { ViewMessageReceipt } from '../../../web/src/lib/conversation/view/contracts.ts';
export type * from '../../../web/src/lib/conversation/view/contracts.ts';
export {
  CONVERSATION_VIEW_LENSES,
  VIEW_PROTOCOL_VERSION,
  VIEW_PROJECTION_VERSION,
} from '../../../web/src/lib/conversation/view/contracts.ts';

export type HistoryMessageRows = Record<string, ViewMessageReceipt['fate'] | 'agent_message'>;
