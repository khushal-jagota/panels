import { is_record } from '../../core/records.ts';
import type { Draft } from '../../connections/drafts/index.ts';
import type { EarlierMessage, EmailDraft, MailPerson } from '../../shared/draftProposal.ts';
import type { DraftView } from './index.ts';

const TOOLS = ['send_email', 'reply_to_thread'];
const MAXIMUM_FILE_BYTES = 25_000_000;
const RECEIVERS = ['to', 'recipientEmail', 'extraRecipients', 'cc', 'bcc'];
const SHOWN = [
  ...RECEIVERS,
  'subject',
  'body',
  'messageBody',
  'fromEmail',
  'attachments',
  'isHtml',
];

/**
 * One address, alone or after a name. The connector and Gmail read stranger forms in their own way,
 * and then an email goes to other people than the card shows.
 */
const PERSON = /^(?:(?:"([^"\\<>@;()\p{C}]+)"|([^"\\<>@;(),\p{C}]+?))\s*<([^<>]+)>|([^<>]+))$/u;
const ADDRESS = /^[^\s"\\<>@;:(),\p{C}]+@[^\s"\\<>@;:(),\p{C}]+$/u;
/** Commas split receivers, but not a comma inside quotes: `"Lee, Ann" <ann@example.com>`. */
function people(value: unknown): MailPerson[] {
  return (Array.isArray(value) ? value : [value])
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    .flatMap((entry) => entry.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
    .map((entry) => {
      const [, quoted, name, after_name, alone] = PERSON.exec(entry.trim()) ?? [];
      const address = (after_name ?? alone)?.trim() ?? '';
      if (!ADDRESS.test(address)) throw new Unclear(entry.trim());
      return { name: (quoted ?? name)?.trim() || null, address };
    });
}
class Unclear extends Error {}
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const person = ({ name, address }: MailPerson) => (name ? `${name} <${address}>` : address);

/** What the User must read before this can go out, or why the card cannot show it. */
function read(draft: Draft): EmailDraft | string {
  try {
    return read_clear(draft);
  } catch (error) {
    if (!(error instanceof Unclear)) throw error;
    return `The receiver ${JSON.stringify(error.message)} is not clear. Write each one as name@example.com or Name <name@example.com>, with a comma between them.`;
  }
}
function read_clear({ tool: { tool }, input, files, account_name }: Draft): EmailDraft | string {
  const [to, cc, bcc] = [
    [input.to, input.recipientEmail, input.extraRecipients].flatMap(people),
    people(input.cc),
    people(input.bcc),
  ];
  const subject = text(input.subject).trim();
  const body = text(input.body) || text(input.messageBody);
  if (input.isHtml === true)
    return 'Write the email as plain text, without isHtml. The User must read exactly what goes out.';
  if (typeof input.body === 'string' && typeof input.messageBody === 'string')
    return 'Give the text one time, in body.';
  if (!to.length) return 'The email has no receiver. Give to.';
  if (!subject) return 'The email has no subject.';
  if (/\p{Cc}/u.test(text(input.subject))) return 'The subject must be one line.';
  if (!body.trim()) return 'The email has no text.';
  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  if (attachments.some((file) => !is_record(file) || !is_record(file.file)))
    return 'Give each file with `panels service file`, and put the printed object in attachments as {"file": …}.';
  if (attachments.some(({ file, ...rest }) => 'mimeType' in rest || 'mimeType' in file))
    return 'Leave out mimeType. The name of the file says what it is.';
  if (attachments.some((file) => file.contentId !== undefined || file.disposition === 'inline'))
    return 'A plain text email has no pictures inside the text. Attach them as files.';
  const file_of = ({ file }: any) => files.findIndex(({ file_id }) => file_id === file.fileId);
  if (attachments.some((attachment) => file_of(attachment) === -1))
    return 'Regular Staff does not know a file in attachments. Give it again with `panels service file`, and save a new draft with the printed object.';
  if (files.reduce((sum, { byte_count }) => sum + byte_count, 0) > MAXIMUM_FILE_BYTES)
    return 'The files are too large for Gmail. It takes 25 MB in one email.';
  // Gmail quietly puts its own address in place of one that it does not know.
  if (input.fromEmail !== undefined && input.fromEmail !== account_name)
    return 'Leave out fromEmail. The email goes out from the address of the account.';
  return {
    kind: 'email',
    from: account_name ? { name: null, address: account_name } : null,
    ...{ to, cc, bcc, subject, body },
    files: attachments.map((attachment) => {
      const index = file_of(attachment);
      const { name, byte_count } = files[index]!;
      return {
        index,
        name: String(attachment.filename ?? attachment.file.name ?? name),
        byte_count,
      };
    }),
    is_reply: tool === 'reply_to_thread',
    other: Object.entries(input)
      .filter(([name]) => !SHOWN.includes(name) && name !== 'threadId')
      .map(([name, value]) => ({
        name,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
  };
}

function plain(email: EmailDraft): string {
  const line = (name: string, all: readonly MailPerson[]) =>
    all.length ? [`${name}: ${all.map(person).join(', ')}`] : [];
  return [
    [
      ...line('From', email.from ? [email.from] : []),
      ...line('To', email.to),
      ...line('Cc', email.cc),
      ...line('Bcc', email.bcc),
      `Subject: ${email.subject}`,
      ...(email.files.length ? [`Files: ${email.files.map(({ name }) => name).join(', ')}`] : []),
      ...email.other.map(({ name, value }) => `${name}: ${value}`),
    ].join('  \n'),
    email.body,
  ].join('\n\n');
}

/** The newest message of the thread. */
function earlier(answer: unknown): EarlierMessage | null {
  const messages = is_record(answer) && Array.isArray(answer.messages) ? answer.messages : [];
  // A draft in the thread is not a message that this answers.
  const last = messages.findLast(
    (one) => is_record(one) && !(Array.isArray(one.labelIds) && one.labelIds.includes('DRAFT')),
  );
  if (!last) return null;
  const at = Number(last.internalDate) || Date.parse(text(last.messageTimestamp));
  return {
    from: text(last.sender),
    at: Number.isFinite(at) ? new Date(at).toISOString() : null,
    // Gmail gives the HTML of a message if it has some, and the snippet is always plain.
    text: /<[a-z!][^>]*>/i.test(text(last.messageText))
      ? text(last.snippet)
      : text(last.messageText) || text(last.snippet),
  };
}

export const email: DraftView<EmailDraft> = {
  word: 'email',
  shows: ({ service, tool: { tool } }) => service === 'gmail' && TOOLS.includes(tool),
  read,
  plain,
  earlier: {
    request: ({ tool: { tool }, input }) =>
      tool === 'reply_to_thread'
        ? { tool: 'fetch_message_by_thread_id', input: { threadId: input.threadId } }
        : null,
    read: earlier,
  },
};
