/** The answers of a connection card, and the words of its request. */
import type { ConnectionCardRowBody } from './conversationView.ts';

export type CardAnswer = 'once' | 'always' | 'everything' | 'allow_command' | 'decline';
export interface CardAnswerChoice {
  value: CardAnswer;
  label: string;
}
export function cardAnswers({ card }: Pick<ConnectionCardRowBody, 'card'>): CardAnswerChoice[] {
  const no: CardAnswerChoice = { value: 'decline', label: 'No' };
  if (card.type === 'command')
    return [
      {
        value: 'allow_command',
        label: card.runs === 'command' ? 'Allow this command' : 'Allow this script',
      },
      no,
    ];
  if (card.type === 'script') return [{ value: 'once', label: 'Allow this script' }, no];
  const once: CardAnswerChoice = { value: 'once', label: 'Allow once' };
  if (card.type !== 'action' || card.tool === null) return [once, no];
  return [
    once,
    { value: 'always', label: 'Always allow' },
    { value: 'everything', label: `Always allow everything in ${card.service_name}` },
    no,
  ];
}

/* The first part stays as it is: an emoji with the characters that belong to it, and line breaks. */
const HIDDEN =
  /(\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?\u200D?|\r\n|[\n\t])|[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** A character that the screen does not show can make one address read as another, so its code stands there. */
export const visible = (text: string): string =>
  text.replace(
    HIDDEN,
    (found: string, keep?: string) =>
      keep ?? `[U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`,
  );

/** What a tool gets, as lines to read. */
export function requestLines(input: string): Array<{ name: string; value: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    parsed = null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return [{ name: 'Request', value: visible(input) }];
  return Object.entries(parsed).map(([key, value]) => ({
    name: visible(
      key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .replace(/^./, (first) => first.toUpperCase()),
    ),
    value: visible(typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
  }));
}
