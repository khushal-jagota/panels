import type { PageBlockName, PageDocument, PageNode, PageThings } from './contracts.ts';
import { thing_of, write_info, write_line, write_paragraph, write_thing } from './write_inline.ts';

/** `second` says that the same kind of list stands right before, so another sign must keep them apart. */
type BlockWriter = (node: PageNode, things: PageThings, second: boolean) => string;

const indent = (text: string, width: number): string => text.replace(/^(?=.)/gm, ' '.repeat(width));

const lists: Partial<Record<PageBlockName, 'bullets' | 'numbers'>> = {
  bulletList: 'bullets',
  taskList: 'bullets',
  orderedList: 'numbers',
};

function write_item(item: PageNode, sign: string, things: PageThings): string {
  const blocks = (item.content ?? []).filter(
    (block) => block.type !== 'paragraph' || write_paragraph(block.content ?? [], things) !== '',
  );
  const words =
    blocks[0]?.type === 'paragraph' ? write_paragraph(blocks.shift()!.content ?? [], things) : '';
  const check = item.type === 'taskItem' ? (item.attrs?.checked ? '[x]' : '[ ]') : '';
  const head = [check, words].filter((part) => part !== '').join(' ');
  const width = sign.length + 1;
  const body = indent(write_blocks(blocks, things), width);
  if (head === '') return body === '' ? sign : `${sign}\n${body}`;
  const start = `${sign} ${indent(head, width).trimStart()}`;
  if (body === '') return start;
  const can_follow_directly = /^ *(?:[-*]|1[.)]) \S/.test(body);
  return `${start}${can_follow_directly ? '\n' : '\n\n'}${body}`;
}

function write_list(sign: (index: number) => string): BlockWriter {
  return (node, things) =>
    (node.content ?? []).map((item, index) => write_item(item, sign(index), things)).join('\n');
}

const write_bullets: BlockWriter = (node, things, second) =>
  write_list(() => (second ? '*' : '-'))(node, things, second);

function write_table(node: PageNode, things: PageThings): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      write_line(cell.content?.[0]?.content ?? [], things).replace(/\|/g, '\\|'),
    ),
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (width === 0) return '';
  const lines = rows.map(
    (row) => `| ${Array.from({ length: width }, (_, column) => row[column] ?? '').join(' | ')} |`,
  );
  lines.splice(1, 0, `|${' --- |'.repeat(width)}`);
  return lines.join('\n');
}

const block_writers: Record<PageBlockName, BlockWriter> = {
  paragraph: (node, things) => write_paragraph(node.content ?? [], things),
  heading: (node, things) => {
    const words = write_line(node.content ?? [], things).replace(/(^|\s)(#+)$/, '$1\\$2');
    return `${'#'.repeat(Number(node.attrs?.level ?? 1))} ${words}`.trimEnd();
  },
  bulletList: write_bullets,
  taskList: write_bullets,
  orderedList: (node, things, second) => {
    const highest = 999_999_999 - (node.content?.length ?? 0);
    const start = Math.min(Math.max(Number(node.attrs?.start ?? 1), 0), highest);
    return write_list((index) => `${start + index}${second ? ')' : '.'}`)(node, things, second);
  },
  blockquote: (node, things) =>
    write_blocks(node.content ?? [], things)
      .split('\n')
      .map((line) => (line === '' ? '>' : `> ${line}`))
      .join('\n'),
  codeBlock: (node) => {
    const text = (node.content ?? []).map((child) => child.text).join('');
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const info = write_info(String(node.attrs?.language ?? ''));
    return `${fence}${info}\n${text === '' ? '' : `${text}\n`}${fence}`;
  },
  horizontalRule: () => '---',
  table: write_table,
  thing_block: (node, things) =>
    `!${write_thing(thing_of(node), things, (node.attrs?.description as string | null) ?? undefined)}`,
};

/** An empty paragraph has no form in Markdown, so it stays out. */
function write_blocks(blocks: readonly PageNode[], things: PageThings): string {
  const written: string[] = [];
  let previous: { list: string | undefined; second: boolean } | undefined;
  for (const block of blocks) {
    const type = block.type as PageBlockName;
    const list = lists[type];
    const second = list !== undefined && previous?.list === list && !previous.second;
    const text = block_writers[type](block, things, second);
    if (text === '') continue;
    written.push(text);
    previous = { list, second };
  }
  return written.join('\n\n');
}

export function write_markdown(page: PageDocument, things: PageThings): string {
  const text = write_blocks(page.content, things);
  return text === '' ? '' : `${text}\n`;
}
