import { createHash } from 'node:crypto';
import { simpleParser, type AddressObject } from 'mailparser';
import { convert } from 'html-to-text';
import { createTransport } from 'nodemailer';
import type { MessageFile, OutgoingMessage, Recipient } from '../contracts.ts';

interface Part {
  partId?: string;
  headers?: { name: string; value: string }[];
  mimeType: string;
  filename?: string;
  body?: { attachmentId?: string; data?: string; size: number };
  parts?: Part[];
}
export interface Mail {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  payload: Part;
}

export async function envelope(mail: Mail) {
  const headers = mail.payload.headers ?? [];
  const parsed = await simpleParser(
    headers
      .filter((h) => /^(from|to|cc|subject|message-id|in-reply-to|references)$/i.test(h.name))
      .map((h) => h.name + ': ' + h.value.replace(/[\r\n]+/g, ' '))
      .join('\r\n') + '\r\n\r\n',
  );
  function contacts(list?: AddressObject | AddressObject[], role?: Recipient['role']): Recipient[] {
    return [list ?? []]
      .flat()
      .flatMap((g) =>
        g.value.flatMap((v) =>
          v.address
            ? [{ address: v.address, ...(v.name && { name: v.name }), ...(role && { role }) }]
            : [],
        ),
      );
  }
  return {
    from: contacts(parsed.from)[0],
    to: [...contacts(parsed.to, 'to'), ...contacts(parsed.cc, 'cc')],
    subject: parsed.subject ?? '',
    parent: parsed.inReplyTo,
    identifier: parsed.messageId,
    references: parsed.references,
  };
}

export function embedded(root: Part, id: string): Buffer | undefined {
  if (root.partId === id && root.body?.data !== undefined)
    return Buffer.from(root.body.data, 'base64url');
  for (const child of root.parts ?? []) {
    const found = embedded(child, id);
    if (found) return found;
  }
}

export async function content(root: Part, open: (file: string) => Promise<Uint8Array>) {
  const files: MessageFile[] = [];
  async function visit(part: Part): Promise<string> {
    const { body, filename, mimeType: type } = part;
    if (
      body &&
      (body.attachmentId || (part.partId !== undefined && body.data !== undefined)) &&
      (filename ||
        !/^text\/(plain|html)$/.test(type) ||
        part.headers?.some(
          (h) => /^content-disposition$/i.test(h.name) && /^attachment/i.test(h.value),
        ))
    ) {
      files.push({
        id: body.attachmentId ?? 'part:' + part.partId,
        name: filename ?? '',
        type,
        size: body.size,
      });
      return '';
    }
    if (part.parts) {
      const words = await Promise.all(part.parts.map(visit));
      if (type === 'multipart/alternative') {
        return (
          words[part.parts.findIndex((p) => p.mimeType === 'text/plain')] ||
          words.find(Boolean) ||
          ''
        );
      }
      return words.filter(Boolean).join('\n');
    }
    if (!body || !/^text\/(plain|html)$/.test(type)) return '';
    const data = body.attachmentId
      ? await open(body.attachmentId)
      : Buffer.from(body.data ?? '', 'base64url');
    const charset = part.headers
      ?.find((h) => /^content-type$/i.test(h.name))
      ?.value.match(/charset=["']?([^;"'\s]+)/i)?.[1];
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset);
    } catch {
      decoder = new TextDecoder();
    }
    const text = decoder.decode(data);
    return type === 'text/html' ? convert(text, { wordwrap: false }) : text;
  }
  return { text: await visit(root), files };
}

export function identifier(attempt: string) {
  return Buffer.from(attempt).toString('base64url') + '@people.invalid';
}

const attemptHeader = 'X-People-Attempt';
function mark(attempt: string) {
  return createHash('sha256').update(attempt).digest('base64url');
}

export function matchesAttempt(mail: Mail, attempt: string) {
  const expected = mark(attempt);
  return mail.payload.headers?.some(
    (h) => h.name.toLowerCase() === attemptHeader.toLowerCase() && h.value.trim() === expected,
  );
}

export async function compose(
  draft: OutgoingMessage,
  from: string,
  reply?: Awaited<ReturnType<typeof envelope>>,
) {
  const recipients = (cc: boolean) =>
    draft.to
      .filter((r) => (r.role === 'cc') === cc)
      .map((r) => ({ name: r.name ?? '', address: r.address }));
  const transport = createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const info = await transport.sendMail({
    from,
    to: recipients(false),
    cc: recipients(true),
    text: draft.text,
    subject: reply ? reply.subject.replace(/^(?!re:)/i, 'Re: ') : draft.subject,
    headers: { [attemptHeader]: mark(draft.attempt) },
    messageId: '<' + identifier(draft.attempt) + '>',
    inReplyTo: reply?.identifier,
    references: reply?.identifier ? [reply.references ?? [], reply.identifier].flat() : undefined,
  });
  return info.message.toString('base64url');
}
