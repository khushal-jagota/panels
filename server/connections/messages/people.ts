import { same_form } from '../../shared/contact_addresses.ts';
import type { History } from './history.ts';
import { envelopeReader, phoneFromChat } from './whatsapp.ts';
import type { Message } from '../../people/messages/contracts.ts';

export type PeopleQuery =
  | { kind: 'since'; mark: string | null }
  | { kind: 'older'; addresses: readonly string[]; page: string | null }
  | { kind: 'sent'; chat: string; id: string };
export type PeoplePage = { messages: Message[]; next: string | null } | boolean;
export type ReadQuery = PeopleQuery & { account: string; own: string };

function position(source: string, cursor: string) {
  const [link, value] = cursor.split(':');
  if (!value || cursor !== link + ':' + value) throw Error('Invalid WhatsApp position.');
  // A new link has a new history even if the account name is unchanged.
  if (link !== source) return 0;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || String(n) !== value)
    throw Error('Invalid WhatsApp position.');
  return n;
}
function phone(value?: string) {
  if (!value) return '';
  const form = same_form(value);
  return form.kind === 'phone' ? form.key : '';
}
export async function peopleRead(
  history: History,
  query: ReadQuery,
  lookupPhone?: (lid: string) => Promise<string | undefined>,
): Promise<PeoplePage> {
  if (query.kind === 'sent') return history.get(query.chat, query.id)?.fromMe === true;
  const cursor = (n: number) => history.source + ':' + n;
  if (query.kind === 'since' && query.mark === null)
    return { messages: [], next: cursor(history.position()) };
  const older = query.kind === 'older';
  const after = older ? 0 : position(history.source, query.mark!);
  const before =
    older && query.page !== null ? position(history.source, query.page) : Number.MAX_SAFE_INTEGER;
  const messages: Message[] = [];
  const addresses = new Set(older ? query.addresses.map(phone).filter(Boolean) : []);
  if (older && !addresses.size) return { messages, next: null };
  const peers = new Map<string, ReturnType<History['contact']>>();
  const details = await envelopeReader();
  const numbers = new Map<string, string>();
  async function address(jid?: string) {
    if (!jid) return '';
    if (!numbers.has(jid)) {
      const value = jid.endsWith('@lid') ? await lookupPhone?.(jid) : phoneFromChat(jid);
      numbers.set(jid, phone(value));
    }
    return numbers.get(jid)!;
  }
  let last = after;
  const own = { address: phone(query.own) };
  for (const { item, position: index } of history.arrivals(after, before, older)) {
    if (!peers.has(item.chat)) peers.set(item.chat, history.contact(item.chat));
    const peer = peers.get(item.chat);
    const group = peer?.group || item.chat.endsWith('@g.us');
    const remote = {
      address: group ? '' : (await address(item.chat)) || phone(peer?.recipient),
      name: peer?.name,
    };
    if (
      older &&
      (!group || item.fromMe) &&
      !addresses.has(remote.address) &&
      !addresses.has(own.address)
    )
      continue;
    const info = details(item);
    if (!info) {
      if (!older) last = index;
      continue;
    }
    const from = item.fromMe
      ? own
      : group
        ? {
            address: phone(item.participantPhone) || (await address(info.participant)),
            name: info.sender ?? (item.sender?.includes('@') ? undefined : item.sender),
          }
        : { ...remote, name: remote.name ?? item.sender };
    const to = group || item.fromMe ? remote : own;
    if (older && ![from.address, to.address].some((address) => addresses.has(address))) continue;
    if (messages.length === 50) return { messages, next: cursor(last) };
    last = index;
    messages.push({
      service: 'whatsapp',
      account: query.account,
      id: item.message,
      conversation: item.chat,
      at: item.at * 1000,
      direction: item.fromMe ? 'out' : 'in',
      from,
      to: [to],
      text: item.original,
      group: group ? peer?.name : undefined,
      answers: info.answers,
      files: item.attachment
        ? [
            {
              id: JSON.stringify([item.chat, item.message]),
              name: item.attachment,
              type: info.type ?? '',
              size: info.size ?? -1,
            },
          ]
        : [],
    });
  }
  return { messages, next: older ? null : cursor(last) };
}
