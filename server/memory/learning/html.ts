import { rendered_page, shows_value } from './rendered_page.ts';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { clean_text } from '../secrets.ts';

export const html_path = (path: string) => /\.html?$/i.test(path);

// Count text nodes so a script can add a second copy without repeating the whole page.
function read_page(html: string, media?: (link: string) => void) {
  const counts = new Map<string, number>();
  const words: string[] = [];
  const add = (value: string) => {
    const key = value.trim().replace(/\s+/g, ' ');
    if (!value) return;
    // Adjacent labels can otherwise form one long string that looks like a credential.
    if (/[\p{L}\p{N}]$/u.test(words.at(-1) ?? '') && /^[\p{L}\p{N}]/u.test(value)) words.push(' ');
    words.push(value);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  // HTML permits an implicit end of the head and an implicit start of the body.
  const document_nodes = (source: string) => parse(source, { scriptingEnabled: false }).childNodes;
  const pending: (DefaultTreeAdapterTypes.ChildNode | '\n')[] = document_nodes(html)
    .slice()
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
    const attr = (key: string) => node.attrs.find((item) => item.name === key)?.value ?? '';
    if (name === 'iframe') {
      const frame = document_nodes(attr('srcdoc'));
      pending.push('\n');
      for (let i = frame.length - 1; i >= 0; i--) pending.push(frame[i]!);
      words.push('\n');
      continue;
    }
    for (const item of node.attrs)
      if (['href', 'src', 'poster'].includes(item.name)) media?.(item.value);
    if (name === 'img') add(attr('alt'));
    if (
      name === 'input' &&
      !node.attrs.some((item) => item.name === 'hidden') &&
      shows_value(attr('type'))
    ) {
      add(attr('value') || attr('placeholder'));
      words.push('\n');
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
  if (/<(?:script|iframe)\b|\son\w+\s*=/i.test(html)) {
    try {
      const rendered = await rendered_page(html);
      const added = rendered
        .filter((value) => {
          const key = value.trim().replace(/\s+/g, ' ');
          const remaining = source.counts.get(key) ?? 0;
          if (!remaining) return true;
          source.counts.set(key, remaining - 1);
          return false;
        })
        .join('\n');
      if (added) return clean_text([source.text, added].filter(Boolean).join('\n'));
    } catch {
      // A broken script, a missing browser or a timeout must never send source to the filer.
    }
  }
  return clean_text(source.text);
}
