/** Cards and forms as inline keyboards. */
import { cut } from '../../logic/answer_parts.ts';
import type { CardButton, CardLink } from '../../place.ts';
import { LONGEST_PLAIN_TEXT } from '../configuration.ts';
import type { OpenForm, SavedValue } from '../contracts.ts';

type Key = { text: string; style?: string } & ({ callback_data: string } | { url: string });
export interface Keyboard {
  inline_keyboard: Key[][];
}
/** Longer labels are cut off on a phone when they share a row. */
const LETTERS_IN_A_ROW = 28;
const LONGEST_LABEL = 64;

function rows(keys: readonly Key[]): Keyboard {
  const inline_keyboard: Key[][] = [];
  let letters = Infinity;
  for (const key of keys) {
    letters += key.text.length + 4;
    if (letters > LETTERS_IN_A_ROW) {
      inline_keyboard.push([]);
      letters = key.text.length;
    }
    inline_keyboard.at(-1)!.push(key);
  }
  return { inline_keyboard };
}
const label = (text: string): string => {
  const letters = [...text];
  return letters.length <= LONGEST_LABEL
    ? text
    : letters.slice(0, LONGEST_LABEL - 1).join('') + '…';
};
export const card_keyboard = (
  card_id: string,
  buttons: readonly CardButton[],
  link: CardLink | null = null,
): Keyboard =>
  rows([
    ...buttons.map(({ id, label: text, look }) => ({
      text: label(text),
      callback_data: `${card_id}:${id}`,
      ...(look ? { style: look === 'yes' ? 'success' : 'danger' } : {}),
    })),
    ...(link ? [{ text: label(link.label), url: link.url }] : []),
  ]);
export const pressed_button = (data: string): { card_id: string; button_id: string } => {
  const at = data.indexOf(':');
  return { card_id: data.slice(0, at), button_id: data.slice(at + 1) };
};

/** The ID of a card is never so short. */
const FORM = 'f';
export const is_form_press = (data: string): boolean => data.startsWith(`${FORM}:`);
const form_key = (text: string, id: string, style?: string): Key => ({
  text: label(text),
  callback_data: `${FORM}:${id}`,
  ...(style ? { style } : {}),
});
/** Each question for words starts so, also one that the home does not know that it posted. */
const REPLY_HERE = 'Reply to this question';
export const asks_for_words = (text: string): boolean => text.startsWith(REPLY_HERE);
const empty_value = (): SavedValue => ({ chosen: [], words: '', files: [] });

/** A form without the place of its question in the chat. */
export type FormStep = Omit<OpenForm, 'message_id' | 'asked_after'>;
/** The next question of a form. Null at its end. */
export function first_question(form: OpenForm['form'], field: number): OpenForm['asks'] | null {
  const next = form.fields[field];
  if (!next) return null;
  if (next.choices.length) return 'choice';
  return next.optional || next.initial !== undefined ? 'maybe_words' : 'words';
}
export function question(open: FormStep): {
  text: string;
  reply_markup: object;
} {
  const { form, field, asks, values } = open;
  const {
    id,
    label: name,
    choices,
    several,
    words,
    files,
    optional,
    initial,
  } = form.fields[field]!;
  const chosen = values[id]?.chosen ?? [];
  const count = form.fields.length > 1 ? ` (${field + 1} of ${form.fields.length})` : '';
  const title = `${name}${count}`;
  if (asks === 'words')
    return {
      text: `${REPLY_HERE}${files && !choices.length ? ' with words, or with files' : ''}:\n\n${title}`,
      reply_markup: { force_reply: true },
    };
  if (asks === 'maybe_words')
    return {
      text: initial === undefined ? title : `${title}\n\n${initial}`,
      reply_markup: rows([
        form_key(initial === undefined ? 'Write' : 'Change', 'words'),
        form_key(initial === undefined ? 'Skip' : 'Keep', 'skip'),
        form_key('Cancel', 'cancel'),
      ]),
    };
  return {
    text: title,
    reply_markup: rows([
      ...choices.map((choice, index) =>
        form_key(
          several ? `${chosen.includes(choice.id) ? '☑' : '☐'} ${choice.label}` : choice.label,
          `c${index}`,
        ),
      ),
      ...(words || files ? [form_key('Own words', 'words')] : []),
      ...(several ? [form_key('Done', 'done', 'success')] : []),
      ...(optional && !several ? [form_key('Skip', 'skip')] : []),
      form_key('Cancel', 'cancel'),
    ]),
  };
}
/** The text as the chat has it. */
export const question_text = (open: FormStep): string =>
  cut(question(open).text, LONGEST_PLAIN_TEXT)[0] ?? '';
/**
 * The form of a question whose number the home did not get. Null if two forms fit, because the
 * answer must not go to the wrong card.
 */
export function form_of_lost_question(
  forms: readonly OpenForm[],
  { message_id: asked, text = '' }: { message_id: number; text?: string },
): OpenForm | null {
  const fits = forms.filter(
    (open) =>
      open.asked_after < asked &&
      (open.message_id === null || asked < open.message_id) &&
      // Telegram takes the spaces at the ends away.
      question_text(open).trim() === text.trim(),
  );
  return fits.length === 1 ? fits[0]! : null;
}
export interface Step {
  readonly open: FormStep;
  /** `same` changes the buttons of the present question. */
  readonly then: 'same' | 'next' | 'cancel' | { readonly notice: string };
}
function to_next_field(open: FormStep): Step {
  const field = open.field + 1;
  return {
    open: { ...open, field, asks: first_question(open.form, field) ?? 'words' },
    then: 'next',
  };
}
export function press_in_form(open: OpenForm, data: string): Step {
  const press = data.slice(FORM.length + 1);
  const field = open.form.fields[open.field]!;
  const value = open.values[field.id] ?? empty_value();
  const with_value = (changed: Partial<SavedValue>) => ({
    ...open,
    values: { ...open.values, [field.id]: { ...value, ...changed } },
  });
  if (press === 'cancel') return { open, then: 'cancel' };
  if (press === 'words') return { open: { ...open, asks: 'words' }, then: 'next' };
  if (press === 'skip') return to_next_field(with_value({ words: field.initial ?? '' }));
  if (press === 'done')
    return !value.chosen.length && !field.optional
      ? { open, then: { notice: 'Choose one or more first.' } }
      : to_next_field(open);
  const choice = field.choices[Number(press.slice(1))]!.id;
  if (!field.several) return to_next_field(with_value({ chosen: [choice] }));
  const chosen = value.chosen.includes(choice)
    ? value.chosen.filter((id) => id !== choice)
    : [...value.chosen, choice];
  return { open: with_value({ chosen }), then: 'same' };
}
export const reply_in_form = (
  open: OpenForm,
  { words, files }: Answer,
  replies: readonly number[],
): Step =>
  to_next_field(with_answer(open, open.form.fields[open.field]!.id, { words, files }, replies));
export type Answer = Pick<SavedValue, 'words' | 'files'>;
export function with_answer(
  open: OpenForm,
  field: string,
  answer: Partial<Answer>,
  replies: readonly number[],
): OpenForm {
  const value = { ...(open.values[field] ?? empty_value()), ...answer };
  const messages = Object.fromEntries(replies.map((reply) => [reply, field]));
  return {
    ...open,
    values: { ...open.values, [field]: value },
    messages: { ...open.messages, ...messages },
  };
}
