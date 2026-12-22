/** Plain display text for previews and native labels. Parse before the caller clips the text. */
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt('commonmark');

export function markdown_text(source: string, links_only = false): string {
  if (links_only && !source.includes('[')) return source;
  const pieces: string[] = [];
  const tokens = markdown.parse(source, {});
  if (
    links_only &&
    !tokens.some((token) => token.children?.some((child) => child.type === 'link_open'))
  )
    return source;
  for (const token of tokens) {
    if (token.type === 'inline')
      pieces.push(
        (token.children ?? [])
          .map((child) =>
            ['text', 'code_inline'].includes(child.type)
              ? child.content
              : ['softbreak', 'hardbreak'].includes(child.type)
                ? ' '
                : '',
          )
          .join(''),
      );
    else if (['fence', 'code_block'].includes(token.type)) pieces.push(token.content);
  }
  return pieces.join(' ');
}
