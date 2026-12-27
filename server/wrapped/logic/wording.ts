export const count = (n: number) => Math.round(n).toLocaleString('en-GB');
export const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${count(n)} times`);
/** A value carries its unit, so no writer can give it another one. */
export const unit = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
/** One decimal for a small number. */
export const short = (n: number) => (n < 10 ? String(Math.round(n * 10) / 10) : count(n));
export const percent = (part: number, whole: number) => `${Math.round((100 * part) / whole)}%`;

export function length_of(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return unit(Math.round(hours / 24), 'day');
  const parts = [hours && unit(hours, 'hour'), minutes % 60 && unit(minutes % 60, 'minute')];
  return parts.filter(Boolean).join(' ');
}

/** The words of a text without its marks, so that “Ok!” and “ok” are the same message. */
export const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' /]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
export const one_line = (text: string) => text.replace(/\s+/g, ' ').trim();

const USUAL = new Set(
  'the a an and or of to for in on at by with from is are be it this that when before after new old one two three make add fix put get show update check move change write find first back into out off about not no day page list near over under than then them they their there these those what which while where between through around across during until without inside outside behind above below along every each other another same more less most some only also last next your have does will again here just very both like'.split(
    ' ',
  ),
);
/** The words of a title that can name its subject. */
export const telling_words = (title: string) =>
  bare(title)
    .split(/[ /]/)
    .filter((word) => word.length > 3 && !USUAL.has(word));
export const starts_word = (word: string) =>
  new RegExp(`\\b${word.replace(/[^\p{L}\p{N}]/gu, '.')}`, 'iu');

/** The same number of items from each part of a long list. */
export const spread = <T>(list: readonly T[], most: number): T[] =>
  list.length <= most
    ? [...list]
    : Array.from({ length: most }, (_, i) => list[Math.floor((i * list.length) / most)]!);
/** For a tile, which has no room for “18 hours 53 minutes”. */
export const narrow = (length: string) => length.replace(/ hours?/, 'h').replace(/ minutes?/, 'm');
