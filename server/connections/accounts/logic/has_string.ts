/** True if a program has this word as a whole string in its text. */
export const has_string = (text: string, word: string): boolean =>
  ["'", '"', '`'].some((quote) => text.includes(quote + word + quote));
