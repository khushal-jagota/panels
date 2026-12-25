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
/** Where each piece is, in this order and with whole words. Null when one is missing. */
function in_order(message: string, pieces: readonly RegExp[]): string[] | null {
  let from = 0;
  const found: string[] = [];
  for (const piece of pieces) {
    piece.lastIndex = from;
    let match = piece.exec(message);
    const cuts_a_word = (where: number) => {
      const around = message.slice(where - 1, where + 1);
      return /^[\p{L}\p{N}]{2}$/u.test(around) && !JOINED_WORDS.test(around);
    };
    while (match && (cuts_a_word(match.index) || cuts_a_word(match.index + match[0].length))) {
      piece.lastIndex = match.index + 1;
      match = piece.exec(message);
    }
    if (!match) return null;
    found.push(match[0]);
    from = match.index + match[0].length;
  }
  return found;
}
/** A model leaves out a sentence in the middle, with or without a mark for it. */
function ways_to_read(quoted: string): string[][] {
  const parts = quoted.split(/ ?\[?(?:…|\.\.\.)\]? ?/);
  const sentences = parts.flatMap((part) => part.split(/(?<=[.!?]["')]?) /));
  return [[quoted], parts, sentences].map((pieces) =>
    pieces.filter((piece) => /[\p{L}\p{N}]/u.test(piece)),
  );
}
function first_found(
  messages: readonly string[],
  quoted: string,
  piece: (text: string) => RegExp,
): string[] | null {
  for (const pieces of ways_to_read(quoted)) {
    if (!pieces.length) return null;
    for (const message of messages) {
      const found = in_order(message, pieces.map(piece));
      if (found) return found;
    }
  }
  return null;
}
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** The marks between the words count too, as an agent writes them in the memory. */
export const are_words_of = (said: readonly string[], quoted: string): boolean =>
  first_found(said.map(plain), plain(quoted), (piece) => new RegExp(escaped(piece), 'gu')) !== null;

/** The words as they stand in the message. Only the letters of the quotation must be the same. */
export function exact_words(said: readonly string[], quoted: string): string | null {
  const found = first_found(said, one_line(quoted), (piece) => {
    const words = piece.match(/[\p{L}\p{M}\p{N}]+/gu)!;
    return new RegExp(`${words.join('[^\\p{L}\\p{M}\\p{N}\\0]+')}[.!?]*`, 'giu');
  });
  return found && found.map(one_line).join(' … ');
}
