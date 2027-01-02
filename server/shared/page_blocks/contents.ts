import type {
  PageBlockWords,
  PageDocument,
  PageLink,
  PageNode,
  PageThing,
  PageThings,
} from './contracts.ts';
import { thing_of } from './write_inline.ts';

const id_of = (node: PageNode): string | null => (node.attrs?.id as string | undefined) ?? null;

/** The blocks that hold words or a thing, in the order of the page. */
function* lines_of(node: PageNode): Generator<PageNode> {
  if (node.type === 'thing_block' || ['paragraph', 'heading', 'codeBlock'].includes(node.type))
    yield node;
  else for (const child of node.content ?? []) yield* lines_of(child);
}

/** The words of each block. The caller says in `name_of` what a reader sees for a thing. */
export function page_words(
  page: PageDocument,
  name_of: (thing: PageThing) => string,
): PageBlockWords[] {
  return [...lines_of(page)].map((line) => ({
    block: id_of(line),
    text:
      line.type === 'thing_block'
        ? [name_of(thing_of(line)), line.attrs?.description].filter(Boolean).join('\n')
        : (line.content ?? [])
            .map((node) =>
              node.type === 'text'
                ? node.text
                : node.type === 'hardBreak'
                  ? '\n'
                  : name_of(thing_of(node)),
            )
            .join(''),
  }));
}

/** Each link to a thing, with the block where it stands. A link to an address outside is not in it. */
export function page_links(
  page: PageDocument,
  read_address: PageThings['read_address'],
): PageLink[] {
  return [...lines_of(page)].flatMap((line) => {
    const block = id_of(line);
    if (line.type === 'thing_block') return [{ block, to: thing_of(line) }];
    const links: PageLink[] = [];
    let previous: unknown;
    for (const node of line.content ?? []) {
      if (node.type === 'thing_link') links.push({ block, to: thing_of(node) });
      const href = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
      // One link with a bold word in it is several pieces of text.
      if (typeof href === 'string' && href !== previous) {
        const to = read_address(href);
        if (to) links.push({ block, to });
      }
      previous = href;
    }
    return links;
  });
}
