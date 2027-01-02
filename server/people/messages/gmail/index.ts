import { readFile } from 'node:fs/promises';
import { PlannerError, type RequestContext } from '../../../core/contracts.ts';
import { NO_ANSWER } from '../../../connections/contracts.ts';
import type { ConnectionOperations } from '../../../connections/service.ts';
import type { Message, MessageService, OutgoingMessage, WriteResult } from '../contracts.ts';
import * as paths from './paths.ts';
import {
  compose,
  content,
  embedded,
  envelope,
  identifier,
  matchesAttempt,
  type Mail,
} from './mail.ts';

const people = { built_in: 'people', name: 'People' };
type Page = { messages?: { id: string }[]; nextPageToken?: string };
type Changes = {
  historyId: string;
  history?: { messagesAdded?: { message: { id: string } }[] }[];
  nextPageToken?: string;
};
const uncertain = { state: 'cannot tell' } as const;
const refused = (reason: string): WriteResult => ({ state: 'refused', reason });
class ReadError extends Error {}
class MissingMessage extends ReadError {}

export function gmail(
  connections: Pick<ConnectionOperations, 'run'> & {
    files: Pick<ConnectionOperations['files'], 'hand_over' | 'open' | 'forget'>;
  },
  account: string,
  caller: RequestContext,
): MessageService {
  async function get<T>(endpoint: string, query: Record<string, string> = {}): Promise<T> {
    try {
      const answer = await connections.run(people, {
        account,
        tool: null,
        input: { method: 'GET', endpoint, query },
      });
      if (answer.state === 'failed' && answer.status === 404 && endpoint === paths.history)
        throw new ReadError('The mail mark expired. Read the history again.');
      if (answer.state === 'failed' && answer.status === 404 && query.format)
        throw new MissingMessage('The message no longer exists.');
      if (answer.state === 'done') {
        const { status, data } = answer.result as { status: number; data: T };
        if (status === 200 && data) return data;
      }
    } catch (error) {
      if (error instanceof ReadError) throw error;
      if (error instanceof PlannerError && error.code === 'agent_forbidden')
        throw new ReadError('People cannot read this account.');
    }
    throw new ReadError('Could not read mail.');
  }
  const profile = () => get<{ historyId: string; emailAddress: string }>(paths.profile);
  const metadata = (id: string) => get<Mail>(paths.message(id), { format: 'metadata' });
  const search = (q: string, pageToken?: string) =>
    get<Page>(paths.messages, { q, ...(pageToken && { pageToken }) });
  async function openFile(id: string, file: string) {
    if (file.startsWith('part:')) {
      const mail = await get<Mail>(paths.message(id), { format: 'full' });
      const bytes = embedded(mail.payload, file.slice(5));
      if (!bytes) throw new ReadError('The file no longer exists.');
      return bytes;
    }
    // The connector streams downloads outside the size limit for JSON responses.
    const { files } = connections;
    try {
      const answer = await connections.run(people, {
        account,
        tool: paths.download,
        input: { messageId: id, attachmentId: file },
      });
      if (answer.state === 'done') {
        const handed = await files.hand_over(caller.principal, answer);
        if (handed.state === 'done') {
          const { fileId, downloadUrl } = handed.result as { fileId: string; downloadUrl: string };
          if (fileId && downloadUrl === '/files/connections/' + fileId) {
            const { path } = files.open(caller.principal, fileId);
            try {
              return await readFile(path);
            } finally {
              files.forget(fileId);
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof PlannerError && error.code === 'agent_forbidden')
        throw new ReadError('People cannot read this account.');
    }
    throw new ReadError('Could not download the mail attachment.');
  }
  async function read(id: string): Promise<Message[]> {
    const mail = await metadata(id);
    if (mail.labelIds?.some((label) => ['DRAFT', 'SPAM', 'TRASH'].includes(label))) return [];
    const headers = await envelope(mail);
    const { payload } = await get<Mail>(paths.message(id), { format: 'full' });
    const { from, to, subject, parent } = headers;
    const reference = parent?.match(/<([^<>\s"]+)>/)?.[1];
    const answers = reference
      ? (await search('rfc822msgid:' + reference)).messages?.[0]?.id
      : undefined;
    return [
      {
        service: 'gmail',
        account,
        id,
        conversation: mail.threadId,
        at: Number(mail.internalDate),
        direction: mail.labelIds?.includes('SENT') ? 'out' : 'in',
        from,
        to,
        subject,
        answers,
        ...(await content(payload, (file) => openFile(id, file))),
      },
    ];
  }
  async function collect(ids: Iterable<string>) {
    const result: Message[] = [];
    for (const id of ids) {
      try {
        result.push(...(await read(id)));
      } catch (error) {
        // A draft can disappear between the history entry and the read.
        if (!(error instanceof MissingMessage)) throw error;
      }
    }
    return result;
  }
  async function write(draft: OutgoingMessage): Promise<WriteResult> {
    if (!draft.to.length || draft.to.some((r) => !valid(r.address)))
      return refused('Check the recipients.');
    if (!draft.answers && !draft.subject?.trim()) return refused('Add a subject.');
    let body;
    try {
      const original = draft.answers ? await metadata(draft.answers) : undefined;
      const reply = original && (await envelope(original));
      if (
        original &&
        (!reply?.identifier || (draft.conversation && original.threadId !== draft.conversation))
      )
        return refused('Cannot identify the message to answer.');
      const raw = await compose(draft, (await profile()).emailAddress, reply);
      body = { raw, ...(original && { threadId: original.threadId }) };
    } catch {
      return refused('Could not prepare mail. Check account access and the original message.');
    }
    try {
      const answer = await connections.run(caller, {
        account,
        tool: null,
        input: { method: 'POST', endpoint: paths.messages + '/send', body },
      });
      if (answer.state === 'waiting') return uncertain;
      if (answer.state === 'failed') {
        if (answer.code === NO_ANSWER || (answer.status ?? 0) >= 500) return uncertain;
        return refused(
          answer.status === 400
            ? 'Check the recipients and message.'
            : 'The account refused the send.',
        );
      }
      const result = answer.result as { status: number; data: { id?: string } };
      return result.status === 200 && result.data.id
        ? { state: 'sent', id: result.data.id }
        : uncertain;
    } catch (error) {
      return error instanceof PlannerError && error.code === 'agent_forbidden'
        ? refused('Sending is not allowed.')
        : uncertain;
    }
  }
  return {
    async readSince(mark) {
      if (mark === null) return { messages: [], mark: (await profile()).historyId };
      const ids = new Set<string>();
      let pageToken: string | undefined;
      let changes: Changes;
      do {
        changes = await get<Changes>(paths.history, {
          startHistoryId: mark,
          historyTypes: 'messageAdded',
          ...(pageToken && { pageToken }),
        });
        for (const entry of changes.history ?? [])
          for (const { message } of entry.messagesAdded ?? []) ids.add(message.id);
        pageToken = changes.nextPageToken;
      } while (pageToken);
      return { messages: await collect(ids), mark: changes.historyId };
    },
    async older(addresses, page) {
      if (!addresses.length) return { messages: [], next: null };
      if (!addresses.every((a) => valid(a) || /^@[^\s<>,;"@]+$/.test(a)))
        throw new ReadError('Check the mail addresses.');
      const query = addresses
        .flatMap((a) => ['from', 'to', 'cc'].map((field) => field + ':"' + a + '"'))
        .join(' ');
      const list = await search('{' + query + '}', page ?? undefined);
      return {
        messages: await collect((list.messages ?? []).map((m) => m.id)),
        next: list.nextPageToken ?? null,
      };
    },
    openFile,
    write,
    async isItThere(draft) {
      try {
        const result = await search('in:sent rfc822msgid:' + identifier(draft.attempt));
        if (result.messages?.length) return 'yes';
        // If Gmail replaces Message-ID, the attempt header can still identify the send.
        if (!draft.to.length || !draft.to.every((r) => valid(r.address))) return 'cannot tell';
        const recipients = draft.to.map((r) => (r.role ?? 'to') + ':"' + r.address + '"').join(' ');
        let token: string | undefined;
        do {
          const page = await search('in:sent {' + recipients + '}', token);
          for (const { id } of page.messages ?? []) {
            if (matchesAttempt(await metadata(id), draft.attempt)) return 'yes';
          }
          token = page.nextPageToken;
        } while (token);
        // An empty search cannot prove refusal. Only write can report one.
        return 'cannot tell';
      } catch {
        return 'cannot tell';
      }
    },
  };
}
function valid(address: string) {
  return /^[^\s<>,;"@]+@[^\s<>,;"@]+$/.test(address);
}
