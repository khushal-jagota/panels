import type { ChoiceSettings } from '../../shared/notebook.ts';

/** The chart colors of the app, one after the other for choices that the home makes. */
const COLOURS = ['sky', 'ochre', 'violet', 'green', 'magenta', 'teal', 'orange', 'red'] as const;
/** More different words than this are no choices. The others stay as they were written. */
export const MOST_CHOICES_FROM_WORDS = 30;
/** `taken` is the number of choices that stand there before it. */
export const choice_from_words = (words: string, taken: number): ChoiceSettings => ({
  name: words.trim(),
  colour: COLOURS[taken % COLOURS.length]!,
  ends_here: false,
});
