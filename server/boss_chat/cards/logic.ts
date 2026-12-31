/** The Markdown and the forms that all kinds of cards share. */
import type { CardButton, CardField, CardForm, FieldValue } from '../place.ts';

/** A fence that no line of the text can end. */
export function code(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([marks]) => marks.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text.trimEnd()}\n${fence}`;
}
export const paragraphs = (...parts: (string | null | undefined | false)[]): string =>
  parts.filter(Boolean).join('\n\n');

export const in_words = (id: string, label: string, optional: boolean): CardField => ({
  id,
  label,
  choices: [],
  several: false,
  words: true,
  files: true,
  optional,
});
export const words_form = (title: string, submit: string, optional = false): CardForm => ({
  title,
  submit,
  fields: [in_words('note', 'Your words', optional)],
});
export const is_empty = (value: FieldValue | undefined): boolean =>
  !value || (!value.chosen.length && !value.words.trim() && !value.files.length);
/** Live HTML does not run in a chat, so a message with a page says where it runs. */
export const live_line = (url: string | null): string =>
  `This message has a live page. ${url ? `[Open it in Regular Staff](${url})` : 'Open it in Regular Staff'}.`;

export const NOT_DELIVERED = 'The agent did not get this answer.';
export const RETRY: CardButton = { id: 'retry', label: 'Retry delivery' };
