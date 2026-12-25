/** `%2e`, `%2f` and `%5c`, also encoded again and again. */
const ENCODED = /%(?:25)*(2e|2f|5c)/gi;
/** Letters and digits need no encoding, and one can hide the encoding of a dot. */
const ENCODED_WORD = /%(3[0-9]|[46][1-9a-f]|[57][0-9a])/gi;
const as_text = (_whole: string, code: string): string =>
  String.fromCharCode(Number.parseInt(code, 16));

/**
 * True when one reader of this path can take a part away with `.` or `..`. `URL` leaves these parts
 * out without a word, so this must see the text before `URL` does.
 */
export function path_has_dots(path: string): boolean {
  return path
    .replace(/[\t\n\r]/g, '')
    .replace(ENCODED_WORD, as_text)
    .replace(ENCODED, as_text)
    .split(/[/\\]/)
    .some((part) => part === '.' || part === '..');
}
