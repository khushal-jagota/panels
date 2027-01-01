/** Cards and forms in Block Kit. The numbers are the limits of Slack. */
import type { CardButton, CardField, CardForm, CardLink } from '../../place.ts';
import type { SlackFile } from '../contracts.ts';

const cut = (text: string, longest: number): string => {
  const letters = [...text];
  return letters.length <= longest ? text : letters.slice(0, longest - 1).join('') + '…';
};
const plain = (text: string, longest: number) => ({
  type: 'plain_text',
  text: cut(text, longest),
  emoji: false,
});
const LONGEST_BUTTON = 75;
const BUTTONS_IN_A_ROW = 25;
const LONGEST_NOTICE = 200;

export function card_blocks(
  texts: readonly string[],
  card_id: string,
  buttons: readonly CardButton[],
  link: CardLink | null = null,
): { text: string; blocks: string } {
  const elements = [
    ...buttons.map(({ id, label, look }) => ({
      type: 'button',
      action_id: id,
      value: card_id,
      text: plain(label, LONGEST_BUTTON),
      ...(look ? { style: look === 'yes' ? 'primary' : 'danger' } : {}),
    })),
    ...(link
      ? [
          {
            type: 'button',
            action_id: 'link',
            text: plain(link.label, LONGEST_BUTTON),
            url: link.url,
          },
        ]
      : []),
  ];
  const rows = [];
  for (let at = 0; at < elements.length; at += BUTTONS_IN_A_ROW)
    rows.push({ type: 'actions', elements: elements.slice(at, at + BUTTONS_IN_A_ROW) });
  const blocks = [
    ...texts.flatMap((text, index) => [
      ...(index ? [{ type: 'divider' }] : []),
      { type: 'markdown', text },
    ]),
    ...rows,
  ];
  // Slack shows `text` in the notification.
  return { text: cut(texts.join('\n'), LONGEST_NOTICE), blocks: JSON.stringify(blocks) };
}

const LONGEST_TITLE = 24;
const MOST_LINES_TO_TICK = 10;
export interface FormTarget {
  readonly card_id: string;
  readonly button_id: string;
  readonly required: readonly string[];
}
export function form_view(form: CardForm, card_id: string, button_id: string): string {
  const required = form.fields.filter(({ optional }) => !optional).map(({ id }) => id);
  return JSON.stringify({
    type: 'modal',
    callback_id: 'card',
    private_metadata: JSON.stringify({ card_id, button_id, required } satisfies FormTarget),
    title: plain(form.title, LONGEST_TITLE),
    submit: plain(form.submit, LONGEST_TITLE),
    close: plain('Cancel', LONGEST_TITLE),
    blocks: form.fields.flatMap(field_inputs),
  });
}
function field_inputs(field: CardField) {
  const { id, label, choices, several, words, files, optional, initial } = field;
  const inputs: { name: string; label: string; element: Record<string, unknown> }[] = [];
  if (choices.length) {
    const options = choices.map((choice) => ({
      text: plain(choice.label, LONGEST_BUTTON),
      value: choice.id,
    }));
    const many = choices.length > MOST_LINES_TO_TICK;
    const type = several
      ? many
        ? 'multi_static_select'
        : 'checkboxes'
      : many
        ? 'static_select'
        : 'radio_buttons';
    inputs.push({ name: 'chosen', label, element: { type, options } });
  }
  if (words)
    inputs.push({
      name: 'words',
      label: inputs.length ? 'Own words' : label,
      element: {
        type: 'plain_text_input',
        multiline: initial === undefined,
        ...(initial === undefined ? {} : { initial_value: initial }),
      },
    });
  if (files)
    inputs.push({
      name: 'files',
      label: inputs.length ? 'Files' : label,
      element: { type: 'file_input', max_files: 10 },
    });
  return inputs.map((input) => ({
    type: 'input',
    block_id: `${id}:${input.name}`,
    label: plain(input.label, 2000),
    // One of several inputs is enough, and Slack cannot say that.
    optional: optional || inputs.length > 1,
    element: { ...input.element, action_id: 'value' },
  }));
}

interface GivenInput {
  value?: string | null;
  selected_option?: { value: string } | null;
  selected_options?: { value: string }[];
  files?: SlackFile[];
}
export type FormState = Record<string, { value?: GivenInput }>;
export function form_values<File>(
  state: FormState,
  load: (file: SlackFile) => File,
): Record<string, { chosen: string[]; words: string; files: File[] }> {
  const values: ReturnType<typeof form_values<File>> = {};
  for (const [block_id, { value: given = {} }] of Object.entries(state)) {
    const at = block_id.lastIndexOf(':');
    const value = (values[block_id.slice(0, at)] ??= { chosen: [], words: '', files: [] });
    const { selected_option, selected_options = [] } = given;
    value.chosen.push(
      ...[...(selected_option ? [selected_option] : []), ...selected_options].map(
        (option) => option.value,
      ),
    );
    value.words += given.value ?? '';
    value.files.push(...(given.files ?? []).map(load));
  }
  return values;
}
