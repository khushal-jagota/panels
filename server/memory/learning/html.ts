import { rendered_page } from './rendered_page.ts';
import { Parser } from 'htmlparser2';
import { clean_text } from '../secrets.ts';

export const html_path = (path: string) => /\.html?$/i.test(path);

// Count text nodes so a script can add a second copy without repeating the whole page.
function read_page(html: string, media?: (link: string) => void, original?: Map<string, number>) {
  const counts = new Map<string, number>();
  const words: string[] = [];
  let excluded = 0;
  let node = '';
  const flush = () => {
    if (!node) return;
    const key = node.trim().replace(/\s+/g, ' ');
    const remaining = original?.get(key) ?? 0;
    if (remaining) original!.set(key, remaining - 1);
    else words.push(node);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    node = '';
  };
  const parser = new Parser({
    onopentag(name, attrs) {
      flush();
      if (excluded || ['script', 'style', 'head'].includes(name)) {
        excluded++;
        return;
      }
      for (const link of [attrs.src, attrs.href, attrs.poster]) if (link) media?.(link);
      if (name === 'img' && attrs.alt) node = attrs.alt;
      if (name === 'input' && attrs.placeholder) node = attrs.placeholder;
      if (name === 'br') words.push('\n');
    },
    onclosetag(name) {
      flush();
      if (excluded) excluded--;
      else if (
        /^(p|div|li|section|h[1-6]|tr|td|th|article|button|label|details|summary|main|template)$/.test(
          name,
        )
      )
        words.push('\n');
    },
    ontext(text) {
      if (!excluded) node += text;
    },
  });
  parser.end(html);
  flush();
  const text = words
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim();
  return { text, counts };
}

export function static_page(html: string, media?: (link: string) => void) {
  return read_page(html, media).text;
}

export async function page_words(html: string, media?: (link: string) => void) {
  const source = read_page(html, media);
  if (/<script\b/i.test(html)) {
    try {
      const rendered = await rendered_page(html);
      const added = read_page(rendered, undefined, source.counts).text;
      if (added) return clean_text([source.text, added].filter(Boolean).join('\n'));
    } catch {
      // A broken script, a missing browser or a timeout must never send source to the filer.
    }
  }
  return clean_text(source.text);
}
