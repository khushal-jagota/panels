/** The message that starts a new Manager. A failed start keeps the saved Manager and says why. */
import { randomUUID } from 'node:crypto';
import type { AreaServices } from '../core/authority/register.ts';
import type { RequestContext } from '../core/contracts.ts';
import { delivery_fate_json } from '../conversation/http.ts';
import { send_message } from '../message_delivery/service.ts';
import { read_agent_conversation } from '../runtime/conversation_start.ts';
import type { Manager } from './contracts.ts';

export async function start_new_manager(
  services: AreaServices,
  caller: RequestContext,
  manager: Manager,
  message: string,
): Promise<Record<string, unknown>> {
  const { conversationSystem, database, clock } = services;
  try {
    if (!conversationSystem) throw new Error('conversation system is unavailable');
    const delivered = await send_message(
      conversationSystem,
      database,
      clock,
      caller,
      { kind: 'manager', id: manager.id },
      message,
      'queue',
      {
        sender_message_id: randomUUID(),
        retain_created_conversation: true,
        system_message: true,
      },
    );
    return { conversation_id: delivered.conversation_id, ...delivery_fate_json(delivered.fate) };
  } catch (error) {
    console.error('Saved manager but its first message failed to start', manager.id, error);
    return {
      conversation_id: read_agent_conversation(database, manager.manager_agent_key),
      fate: 'failed',
      error:
        'The manager was saved, but startup did not complete. Inspect its conversation before you retry the goal.',
    };
  }
}
