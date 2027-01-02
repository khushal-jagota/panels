import { same_form } from '../../../shared/contact_addresses.ts';
import { createHash } from 'node:crypto';
import type {
  ConnectionOperations,
  PeopleQuery,
  PeoplePage,
} from '../../../connections/service.ts';
import { NO_ANSWER } from '../../../connections/contracts.ts';
import { PlannerError, type RequestContext } from '../../../core/contracts.ts';
import type { MessageService, OutgoingMessage } from '../contracts.ts';

function destination(message: OutgoingMessage) {
  const recipient = message.to[0];
  if (!message.attempt || !recipient || message.to.length !== 1 || !message.text.trim())
    return null;
  if (!recipient.address && message.conversation)
    return { chat: message.conversation, address: '' };
  const form = same_form(recipient.address);
  if (form.kind !== 'phone') return null;
  const address = form.key;
  const chat = message.conversation ?? address.replace(/^\+(\d+)$/, '$1@s.whatsapp.net');
  return { chat, address };
}

// Match the device ID format so a later lookup needs only the original attempt.
function messageId(account: string, attempt: string) {
  return (
    '3EB0' +
    createHash('sha256')
      .update(JSON.stringify([account, attempt]))
      .digest('hex')
      .slice(0, 18)
      .toUpperCase()
  );
}
export function whatsapp(
  connections: Pick<ConnectionOperations, 'run'>,
  account: string,
  caller: RequestContext,
): MessageService {
  async function read(tool: string, input: Record<string, unknown>) {
    const answer = await connections.run(
      { built_in: 'people', name: 'People' },
      { account, tool, input, only_reads: true },
    );
    if (answer.state !== 'done')
      throw Error(answer.state === 'failed' ? answer.message : 'WhatsApp approval required.');
    return answer.result;
  }
  async function page(query: Exclude<PeopleQuery, { kind: 'sent' }>) {
    return (await read('search_messages', { query })) as Exclude<PeoplePage, boolean>;
  }
  return {
    async readSince(mark) {
      const result = await page({ kind: 'since', mark });
      return { messages: result.messages, mark: result.next! };
    },
    older(addresses, pageMark) {
      return page({ kind: 'older', addresses, page: pageMark });
    },
    async openFile(message, file) {
      const [chat, id] = JSON.parse(file);
      if (id !== message || typeof chat !== 'string')
        throw Error('Choose a file from this message.');
      return (await read('open_media', { chat, message })) as Uint8Array;
    },
    async write(message) {
      const target = destination(message);
      if (!target)
        return {
          state: 'refused',
          reason: 'Choose one WhatsApp recipient and give the message and attempt.',
        };
      const id = messageId(account, message.attempt);
      try {
        const result = await connections.run(caller, {
          account,
          tool: 'write_answer',
          whatsappAttempt: { id, address: target.address },
          input: {
            chat: target.chat,
            text: message.text,
            ...(message.answers && { message: message.answers }),
          },
        });
        if (result.state === 'done' && (result.result as { id?: string }).id === id)
          return { state: 'sent', id };
        if (result.state === 'failed' && result.code !== NO_ANSWER)
          return { state: 'refused', reason: result.message };
      } catch (error) {
        if (error instanceof PlannerError && ['validation', 'agent_forbidden'].includes(error.code))
          return { state: 'refused', reason: error.message };
      }
      return { state: 'cannot tell' };
    },
    async isItThere(message) {
      const target = destination(message);
      if (!target) return 'no';
      try {
        const query: PeopleQuery = {
          kind: 'sent',
          chat: target.chat,
          id: messageId(account, message.attempt),
        };
        if ((await read('search_messages', { query })) === true) return 'yes';
      } catch {
        /* The account or its approval can have gone away. */
      }
      return 'cannot tell';
    },
  };
}
