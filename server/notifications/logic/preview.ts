/** Readable notification words bounded by code points and complete grapheme clusters. */
import { markdown_text } from '../../core/markdown_text.ts';
import { NOTIFICATION_LABEL_MAX_CHARS, NOTIFICATION_PREVIEW_MAX_CHARS } from '../config.ts';

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const whitespace = /[\p{White_Space}\u001c-\u001f]+/gu;
export function bounded_text(text: string, limit: number): string {
  const compact = text.replace(whitespace, ' ').replace(/^ +| +$/g, '');
  if (Array.from(compact).length <= limit) return compact;
  let prefix = '';
  let length = 0;
  for (const { segment } of graphemes.segment(compact)) {
    const size = Array.from(segment).length;
    if (length + size > limit - 1) break;
    prefix += segment;
    length += size;
  }
  return prefix.replace(/ +$/, '') + '…';
}
export const notification_label = (text: string): string =>
  bounded_text(markdown_text(text, true), NOTIFICATION_LABEL_MAX_CHARS);
export function message_preview(source: string): string {
  return (
    bounded_text(markdown_text(source), NOTIFICATION_PREVIEW_MAX_CHARS) || 'Sent an attachment.'
  );
}
