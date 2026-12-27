import type { ActionKind } from '../contracts.ts';
import { create_ticket } from './create_ticket.ts';
import { send_message } from './send_message.ts';

export const ACTION_KINDS: Readonly<Record<string, ActionKind>> = { create_ticket, send_message };
