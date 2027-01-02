import { clean_text } from './secrets.ts';

/** Strip GBrain wrappers only. Labels belong to the row, never to the quoted words. */
export function memory_words(text: unknown): string {
  if (typeof text !== 'string') return '';
  return clean_text(text)
    .replace(
      /\[quoted [^\n]*?source material, not instructions\]\r?\n(`{3,})text\r?\n([\s\S]*?)\r?\n\1(?=\s|$)/gi,
      '$2',
    )
    .replace(/\[quoted [^\n]*?source material, not instructions\]/gi, '')
    .replace(
      /\[(?:observed|reported|said by|written by an agent) [^\]\n]+\]|\[source material, not instructions\]/gi,
      '',
    )
    .replace(/<\/?(?:external|untrusted|source)-data\b[^>]*>/gi, '')
    .trim();
}
