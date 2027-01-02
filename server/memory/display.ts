import { clean_text } from './secrets.ts';

export function memory_words(text: unknown): string {
  if (typeof text !== 'string') return '';
  if (/^\s*(?:\{\s*"|\[\s*\{)/.test(text)) return '';
  return clean_text(text)
    .replace(/\[quoted [^\n]*?source material, not instructions\]/gi, '')
    .replace(/\[observed [^\]]+\]|\[reported [^\]]+\]|\[said by [^\]]+\]/gi, '')
    .replace(/<\/?(?:external|untrusted|source)-data[^>]*>|<!--.*?-->|\x60\x60\x60(?:text)?/gs, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|\b[\w-]+(?:\/[\w.-]+)+\b/g, '')
    .replace(/\[\s*\]|\[written by an agent[^\]]*\]|\[source material, not instructions\]/gi, '')
    .replace(/\b(fact)(s?)\b/gi, 'thing$2 remembered')
    .trim();
}
