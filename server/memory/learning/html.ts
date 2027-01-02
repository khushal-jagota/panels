import { rendered_page } from './rendered_page.ts';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { clean_text } from '../secrets.ts';

export const html_path = (path: string) => /\.html?$/i.test(path);

// Count text nodes so a script can add a second copy without repeating the whole page.
function read_page(html: string, media?: (link: string) => void, original?: Map<string, number>) {
  const counts = new Map<string, number>();
  const words: string[] = [];
  const add = (value: string) => {
    const key = value.trim().replace(/\s+/g, ' ');
    const remaining = original?.get(key) ?? 0;
    if (original && remaining) original.set(key, remaining - 1);
    else words.push(value);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  // HTML permits an implicit end of the head and an implicit start of the body.
  const pending: (DefaultTreeAdapterTypes.ChildNode | '\n')[] = parse(html, {
    scriptingEnabled: false,
  })
    .childNodes.slice()
    .reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (node === '\n') {
      words.push(node);
      continue;
    }
    if ('value' in node) {
      add(node.value);
      continue;
    }
    if (!('tagName' in node)) continue;
    const name = node.tagName;
    if (['head', 'script', 'style'].includes(name)) continue;
    for (const attr of node.attrs) {
      if (['href', 'src', 'poster'].includes(attr.name)) media?.(attr.value);
      if (
        (name === 'img' && attr.name === 'alt') ||
        (name === 'input' && attr.name === 'placeholder')
      )
        add(attr.value);
    }
    if (
      /^(br|p|div|li|section|h[1-6]|tr|td|th|article|button|label|details|summary|main|template)$/.test(
        name,
      )
    )
      pending.push('\n');
    const children = 'content' in node ? node.content.childNodes : node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
  }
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
