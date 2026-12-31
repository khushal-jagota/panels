import type { SlackFile, SlackLink, SlackMessage } from '../contracts.ts';

/** A program that posts with the login of the User posts as the User. */
const TAKEN = new Set([undefined, 'file_share', 'thread_broadcast', 'me_message', 'bot_message']);
export const is_from_the_user = (message: SlackMessage, link: SlackLink): boolean =>
  message.user === link.member && TAKEN.has(message.subtype);

/** The words of a message, with what it forwards. A program can write only blocks. */
export function message_text(message: SlackMessage): string {
  const attachments = message.attachments ?? [];
  const forwarded = attachments
    .filter(({ is_share }) => is_share)
    .map(({ text, fallback }) => plain_text(text ?? fallback ?? ''))
    .filter(Boolean);
  const own =
    plain_text(message.text ?? '') ||
    (forwarded.length ? '' : plain_text(block_words(message.blocks).join('\n'))) ||
    attachments
      .filter(({ is_share }) => !is_share)
      .map(({ text, fallback }) => plain_text(text ?? fallback ?? ''))
      .join('\n');
  const links = shared_files(message)
    .filter(is_a_link)
    .map(({ name, title, permalink }) => `[${title ?? name ?? 'File'}](${permalink})`);
  return [
    own,
    ...(forwarded.length || attachments.some(({ is_share, files }) => is_share && files?.length)
      ? [['Forwarded:', ...forwarded].join('\n\n')]
      : []),
    ...links,
  ]
    .filter((part) => part.trim())
    .join('\n\n');
}
const shared_files = (message: SlackMessage): SlackFile[] => [
  ...(message.files ?? []),
  ...(message.attachments ?? []).flatMap(({ is_share, files }) => (is_share ? (files ?? []) : [])),
];
/** Its bytes are at another service, for example in Google Drive. */
const is_a_link = ({ is_external, permalink }: SlackFile): boolean =>
  Boolean(is_external && permalink);
/** A file that was deleted or hidden has no address. */
export const message_files = (message: SlackMessage): SlackFile[] =>
  shared_files(message).filter((file) => !is_a_link(file) && file.url_private);

function block_words(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(block_words);
  if (typeof value !== 'object' || value === null) return [];
  const { text, elements, fields, rows } = value as Record<string, unknown>;
  return [
    ...(typeof text === 'string' ? [text] : block_words(text)),
    ...[elements, fields, rows].flatMap(block_words),
  ];
}

/** Slack puts links and names between angle brackets, and escapes the brackets that a person types. */
export function plain_text(text: string): string {
  return text
    .replace(/<([^<>|]*)(?:\|([^<>]*))?>/g, (_, target: string, label?: string) => {
      if (/^[@#]/.test(target)) return label ? target[0] + label.replace(/^[@#]/, '') : target;
      if (target.startsWith('!')) return label ?? '@' + target.slice(1);
      const address = target.replace(/^mailto:/, '');
      return !label || label === address || address === `http://${label}`
        ? address
        : `[${label}](${address})`;
    })
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}
