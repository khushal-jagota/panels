import { same_form } from '../../shared/contact_addresses.ts';
import type { RequestContext } from '../../core/contracts.ts';
import { NO_ANSWER } from '../../connections/contracts.ts';
import type { ConnectionOperations } from '../../connections/service.ts';
import { IMESSAGE, WRITE_ANSWER } from '../../shared/message_replies.ts';
import type {
  Contact,
  Message,
  MessageService,
  OutgoingMessage,
  WriteResult,
} from './contracts.ts';

export const people = { built_in: 'people', name: 'People' };
type Entry = Omit<Message, 'service' | 'account'> & { sent: boolean };
type Page = { messages: Entry[]; mark: string; next: string | null };
const unknown: WriteResult = { state: 'cannot tell' };

function address_key(value?: string | null) {
  const form = same_form(value ?? '');
  if (!('key' in form) || form.key.endsWith('@s.whatsapp.net')) return '';
  return form.key;
}

// A number can be useful for search even when it has no comparison key.
function contact(person: Contact): Contact {
  const raw = person.address;
  const number = /^\s*(?:tel:)?[+(*#\s]*\d/i.test(raw) && !raw.includes('@');
  return { ...person, address: address_key(raw) || (number ? raw : '') };
}

export function imessage(
  connections: ConnectionOperations,
  account: string,
  caller: RequestContext,
) {
  if (connections.accounts.read(account).service !== IMESSAGE)
    throw Error('Choose an iMessage account.');
  async function read(endpoint: string, query: Record<string, unknown>) {
    const answer = await connections.run(people, {
      account,
      tool: null,
      input: { method: 'GET', endpoint, query },
    });
    if (answer.state !== 'done')
      throw Error(answer.state === 'failed' ? answer.message : 'Allow People to read iMessage.');
    return answer.result;
  }
  async function page(query: Record<string, unknown>) {
    return (await read('/people/messages', query)) as Page;
  }
  function message({ sent: _sent, ...item }: Entry): Message {
    const from = contact(item.from);
    const to = item.to.map(contact);
    return { ...item, from, to, account, service: IMESSAGE };
  }

  // Messages does not carry our attempt ID. Keep only the position before each attempt.
  const positions = new Map<string, string>();
  const attempts = new Map<string, Promise<WriteResult>>();
  async function confirmed(out: OutgoingMessage) {
    let after = positions.get(out.attempt);
    if (!after) return;
    let match: Entry | undefined;
    for (;;) {
      const result = await page({ after });
      for (const row of result.messages) {
        if (row.direction !== 'out' || row.text !== out.text || row.files.length) continue;
        if (
          out.conversation
            ? row.conversation !== out.conversation
            : row.group !== undefined ||
              row.to.length !== 1 ||
              !address_key(row.to[0]?.address) ||
              address_key(row.to[0]?.address) !== address_key(out.to[0]?.address)
        )
          continue;
        if (match) return;
        match = row;
      }
      if (!result.next) return match?.sent ? match.id : undefined;
      after = result.next;
    }
  }
  async function send(out: OutgoingMessage): Promise<WriteResult> {
    const chat = out.conversation || (out.to.length === 1 && address_key(out.to[0]?.address));
    if (!chat) return { state: 'refused', reason: 'Choose one address or an existing chat.' };
    try {
      const { mark } = await page({ after: null });
      positions.set(out.attempt, mark);
    } catch {
      /* The Mac can allow sending without history. */
    }
    try {
      const answer = await connections.run(caller, {
        account,
        tool: WRITE_ANSWER,
        input: { chat, text: out.text },
      });
      if (answer.state === 'failed')
        return answer.code === NO_ANSWER ? unknown : { state: 'refused', reason: answer.message };
      if (answer.state === 'waiting') return unknown;
    } catch (error) {
      return { state: 'refused', reason: String(error) };
    }
    const id = await confirmed(out).catch(() => undefined);
    return id ? { state: 'sent', id } : unknown;
  }
  return {
    async readSince(mark: string | null) {
      const result = await page({ after: mark });
      return { messages: result.messages.map(message), mark: result.mark };
    },
    async older(addresses: readonly string[], before: string | null) {
      // The Mac runs JavaScriptCore without the shared phone library.
      const wanted = new Set(addresses.map(address_key).filter(Boolean));
      const { rows } = (await read('/people/messages', { participants: true })) as {
        rows: { room: string; address?: string; peer?: string }[];
      };
      const rooms = new Set<string>();
      for (const row of rows) {
        if (
          wanted.has(address_key(row.address)) ||
          (!row.room.includes(';+;') && wanted.has(address_key(row.peer)))
        )
          rooms.add(row.room);
      }
      const result = await page({ rooms: [...rooms], before });
      return { messages: result.messages.map(message), next: result.next };
    },
    async openFile(message: string, file: string) {
      return (await read('/people/file', { message, file })) as Uint8Array;
    },
    write(out: OutgoingMessage) {
      const prior = attempts.get(out.attempt);
      if (prior) return prior;
      const result = send(out);
      attempts.set(out.attempt, result);
      return result;
    },
    async isItThere(out: OutgoingMessage) {
      const result = await attempts.get(out.attempt);
      if (result?.state === 'refused') return 'no';
      if (result?.state === 'sent') return 'yes';
      return (await confirmed(out).catch(() => undefined)) ? 'yes' : 'cannot tell';
    },
  } satisfies MessageService;
}
