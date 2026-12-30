/** Finds the User's exact words. A model that quotes them changes marks and leaves out sentences. */
import { one_line, with_marks_again } from './page_parts.ts';

/** What a model writes in another way, although the words are the same. */
export const plain = (text: string) =>
  one_line(
    with_marks_again(text).replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replaceAll('\\"', '"'),
  );
/** These have no space between words. */
const JOINED_WORDS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
interface Stretch {
  readonly from: number;
  readonly to: number;
}
/** Where each piece is, in this order and with whole words. Null when one is missing. */
function in_order(message: string, pieces: readonly string[]): Stretch[] | null {
  const cuts_a_word = (where: number) => {
    const around = message.slice(where - 1, where + 1);
    return /^[\p{L}\p{N}]{2}$/u.test(around) && !JOINED_WORDS.test(around);
  };
  const found: Stretch[] = [];
  for (const piece of pieces) {
    let from = message.indexOf(piece, found.at(-1)?.to ?? 0);
    while (from >= 0 && (cuts_a_word(from) || cuts_a_word(from + piece.length)))
      from = message.indexOf(piece, from + 1);
    if (from < 0) return null;
    found.push({ from, to: from + piece.length });
  }
  return found;
}
/** A model leaves out a sentence in the middle, with or without a mark for it. */
function ways_to_read(quoted: string): string[][] {
  const parts = quoted.split(/ ?\[?(?:…|\.\.\.)\]? ?/);
  const sentences = parts.flatMap((part) => part.split(/(?<=[.!?]["')]?) /));
  return [[quoted], parts, sentences]
    .map((pieces) => pieces.filter((piece) => /[\p{L}\p{N}]/u.test(piece)))
    .filter((pieces) => pieces.length > 0);
}

/** Where the words begin in a message. The marks between them count too. Null when they are not in it. */
export function place_of(message: string, quoted: string): number | null {
  const text = plain(message);
  for (const pieces of ways_to_read(plain(quoted))) {
    const found = in_order(text, pieces);
    if (found) return found[0]!.from;
  }
  return null;
}
export const are_words_of = (said: readonly string[], quoted: string): boolean =>
  said.some((message) => place_of(message, quoted) !== null);

/** Small letters with one space between the words, and where each of them stands in the text. */
function only_words(text: string): { words: string; places: number[] } {
  let words = '';
  const places: number[] = [];
  const add = (letters: string, place: number) => {
    words += letters;
    for (let one = 0; one < letters.length; one++) places.push(place);
  };
  // A zero stands between two parts of a message that are not one.
  for (const { 0: word, index } of text.matchAll(/[\p{L}\p{M}\p{N}]+|\0/gu)) {
    if (words) add(' ', index);
    for (let at = 0; at < word.length; at++) add(word[at]!.toLowerCase(), index + at);
  }
  return { words, places };
}
/** Where each stretch of the words stands in the message. */
export function exact_places(text: string, quoted: string): [number, number][] | null {
  const { words, places } = only_words(text);
  for (const pieces of ways_to_read(one_line(quoted))) {
    const found = in_order(
      words,
      pieces.map((piece) => only_words(piece).words),
    );
    if (found) return found.map(({ from, to }) => [places[from]!, places[to - 1]! + 1]);
  }
  return null;
}
/** The words as they stand in the message. Only the letters of the quotation must be the same. */
export function exact_words(said: readonly string[], quoted: string): string | null {
  const messages = said.map((text) => ({ text, ...only_words(text) }));
  for (const pieces of ways_to_read(one_line(quoted)))
    for (const { text, words, places } of messages) {
      const found = in_order(
        words,
        pieces.map((piece) => only_words(piece).words),
      );
      if (found)
        return found
          .map(({ from, to }) => {
            const end = places[to - 1]! + 1;
            return one_line(
              text.slice(places[from], end) + /^[.!?]*/.exec(text.slice(end, end + 3))![0],
            );
          })
          .join(' … ');
    }
  return null;
}
