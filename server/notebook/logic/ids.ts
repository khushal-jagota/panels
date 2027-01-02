import { createHash } from 'node:crypto';

/**
 * An id that is always the same for the same words, in the form of each id of the notebook. So what
 * the home makes by itself has its old id again after an undo, or in the second try of an import.
 */
export function id_from(...words: readonly string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(words)).digest('hex');
  const variant = '89ab'[parseInt(hash[16]!, 16) % 4]!;
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
