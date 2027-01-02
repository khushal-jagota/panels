import MarkdownIt, { type Token } from 'markdown-it';
import type { PageDocument, PageMark, PageNode, PageThings } from './contracts.ts';
import { is_safe_href } from './definition.ts';
import { thing_of } from './write_inline.ts';

const markdown = new MarkdownIt({ maxNesting: Infinity })
  // An unused `[name]: address` leaves no trace in the result, and its words are then gone.
  .disable('reference');
markdown.normalizeLink = (href) => href;
markdown.validateLink = is_safe_href;

markdown.inline.ruler.before('html_inline', 'line_break', (state, silent) => {
  const found = /^<br\s*\/?>/i.exec(state.src.slice(state.pos, state.pos + 12));
  if (!found) return false;
  if (!silent) state.push('hardbreak', 'br', 0);
  state.pos += found[0].length;
  return true;
});

markdown.core.ruler.after('block', 'task_items', ({ tokens }) => {
  const lists: string[] = [];
  tokens.forEach((token, index) => {
    if (token.type.endsWith('_list_open')) lists.push(token.type);
    if (token.type.endsWith('_list_close')) lists.pop();
    const words = tokens[index + 2];
    // A numbered list holds no check, so there `[x]` stays as words.
    if (token.type !== 'list_item_open' || lists.at(-1) !== 'bullet_list_open') return;
    if (tokens[index + 1]?.type !== 'paragraph_open' || words?.type !== 'inline') return;
    const check = /^\[([ xX])\](?:[ \t]+|$|(?=\n))/.exec(words.content);
    if (!check) return;
    token.meta = { checked: check[1] !== ' ' };
    words.content = words.content.slice(check[0].length);
  });
});

/** The cells of one line, split as `markdown-it` splits them. */
function cells_of(line: string): string[] {
  const cells = [''];
  for (let at = 0; at < line.length; at++) {
    if (line[at] !== '|') cells[cells.length - 1] += line[at];
    else if (line[at - 1] === '\\') cells[cells.length - 1] = `${cells.at(-1)!.slice(0, -1)}|`;
    else cells.push('');
  }
  if (cells[0]!.trim() === '') cells.shift();
  if (cells.at(-1)?.trim() === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

// Markdown drops each cell that stands to the right of the last heading.
markdown.core.ruler.after('block', 'cells_without_heading', (state) => {
  const lines = state.src.split('\n');
  let row: Token | undefined;
  let count = 0;
  state.tokens = state.tokens.flatMap((token) => {
    if (token.type === 'tr_open') [row, count] = [token, 0];
    if (token.type === 'td_open') count++;
    if (token.type !== 'tr_close' || count === 0 || !row?.map) return [token];
    const line = lines[row.map[0]]!.replace(/^[\s>]*/, '');
    const extra = cells_of(line.trim()).slice(count);
    return [
      ...extra.flatMap((content) => {
        const words = new state.Token('inline', '', 0);
        words.content = content;
        words.children = [];
        return [new state.Token('td_open', 'td', 1), words, new state.Token('td_close', 'td', -1)];
      }),
      token,
    ];
  });
});

const empty_paragraph = (): PageNode => ({ type: 'paragraph' });
const with_content = (node: PageNode, content: PageNode[]): PageNode =>
  content.length ? { ...node, content } : node;

function read_inline(tokens: readonly Token[], things: PageThings): PageNode[] {
  const nodes: PageNode[] = [];
  const marks: PageMark[] = [];
  const marked = (node: PageNode, more: PageMark[] = []): PageNode => {
    const all = [...marks, ...more].filter(
      (mark, index, list) => list.findIndex(({ type }) => type === mark.type) === index,
    );
    return all.length ? { ...node, marks: all } : node;
  };
  const add_text = (text: string, more: PageMark[] = []) => {
    if (text === '') return;
    const node = marked({ type: 'text', text }, more);
    const last = nodes.at(-1);
    if (last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(node.marks))
      last.text += text;
    else nodes.push(node);
  };
  /** For a link without words. If the address is empty too, the title is all that somebody wrote. */
  const add_address = (link: PageMark) => {
    const { href, title } = link.attrs as { href: string; title: string | null };
    if (href === '') add_text(title ?? '');
    else add_text(href, [link]);
  };
  const close = (type: PageMark['type']) =>
    marks.splice(
      marks.findLastIndex((mark) => mark.type === type),
      1,
    );

  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    switch (token.type) {
      case 'text':
        add_text(token.content);
        break;
      case 'softbreak':
        add_text(' ');
        break;
      case 'hardbreak':
        nodes.push(marked({ type: 'hardBreak' }));
        break;
      case 'code_inline':
        add_text(token.content, [{ type: 'code' }]);
        break;
      case 'strong_open':
        marks.push({ type: 'bold' });
        break;
      case 'strong_close':
        close('bold');
        break;
      case 'em_open':
        marks.push({ type: 'italic' });
        break;
      case 'em_close':
        close('italic');
        break;
      case 's_open':
        marks.push({ type: 'strike' });
        break;
      case 's_close':
        close('strike');
        break;
      case 'link_open': {
        const end = tokens.findIndex((other, index) => index > at && other.type === 'link_close');
        const inside = tokens.slice(at + 1, end);
        const href = String(token.attrGet('href') ?? '');
        const thing = things.read_address(href);
        const title = title_of(token);
        const words = plain_words(inside);
        const plain = title === null && inside.every((child) => child.type === 'text');
        // Other words than the name are words that somebody chose, so they stay.
        if (thing && plain && (words.trim() === '' || same_name(words, things.name_of(thing)))) {
          const { kind, id, part } = thing;
          nodes.push(marked({ type: 'thing_link', attrs: { kind, thing: id, part } }));
          at = end;
          break;
        }
        const shows_nothing =
          words.trim() === '' &&
          !inside.some((child) => ['image', 'code_inline'].includes(child.type));
        if (shows_nothing) {
          add_address(link_to(href, title));
          at = end;
          break;
        }
        marks.push(link_to(href, title));
        break;
      }
      case 'link_close':
        close('link');
        break;
      case 'image': {
        // A page has no picture inside a link, so the link then follows the picture.
        const around = marks.findIndex((mark) => mark.type === 'link');
        const [outer] = around === -1 ? [] : marks.splice(around, 1);
        const href = String(token.attrGet('src') ?? '');
        const title = title_of(token);
        const thing = things.read_address(href);
        const words = description_of(token);
        if (thing) {
          const { kind, id, part } = thing;
          const own_words = same_name(words, things.name_of(thing)) ? '' : words;
          const description = [own_words, title ?? ''].map((text) => text.trim()).filter(Boolean);
          nodes.push({
            type: 'thing_block',
            attrs: { kind, thing: id, part, description: description.join(' ') || null },
          });
        } else if (words.trim() === '') add_address(link_to(href, title));
        else add_text(words, [link_to(href, title)]);
        if (outer) {
          add_text(' ');
          add_address(outer);
          marks.splice(around, 0, outer);
        }
        break;
      }
      default:
        throw new Error(`A page cannot read "${token.type}" from Markdown.`);
    }
  }
  return nodes;
}

const link_to = (href: string, title: string | null): PageMark => ({
  type: 'link',
  attrs: { href, title },
});

const same_name = (words: string, name: string): boolean =>
  words.replace(/\s+/g, ' ').trim() === name.replace(/\s+/g, ' ').trim();

const title_of = (token: Token): string | null => {
  const title = token.attrGet('title');
  return title === null ? null : String(title);
};

/** A description is plain text. With a link or a picture in it, it stays as it was written. */
const description_of = (image: Token): string =>
  image.children?.some(({ type }) => type === 'link_open' || type === 'image')
    ? image.content
    : plain_words(image.children ?? []);

const plain_words = (tokens: readonly Token[]): string =>
  tokens
    .map((token) =>
      token.type === 'softbreak' || token.type === 'hardbreak'
        ? ' '
        : token.children?.length
          ? plain_words(token.children)
          : token.content,
    )
    .join('');

/** A heading and a cell hold no block, so a thing in them is a link. */
const read_line = (token: Token, things: PageThings): PageNode[] =>
  read_inline(token.children ?? [], things).map((node) => {
    if (node.type !== 'thing_block') return node;
    const { description, ...thing } = node.attrs!;
    if (typeof description !== 'string') return { type: 'thing_link', attrs: thing };
    const href = things.address_of(thing_of(node));
    return { type: 'text', text: description, marks: [link_to(href, null)] };
  });

function read_paragraph(token: Token, things: PageThings): PageNode[] {
  const blocks: PageNode[] = [];
  let line: PageNode[] = [];
  const end_line = () => {
    if (line.some((node) => node.type !== 'text' || node.marks || node.text!.trim() !== ''))
      blocks.push({ type: 'paragraph', content: line });
    line = [];
  };
  for (const node of read_inline(token.children ?? [], things)) {
    if (node.type !== 'thing_block') {
      line.push(node);
      continue;
    }
    end_line();
    blocks.push(node);
  }
  end_line();
  return blocks;
}

class BlockReader {
  private at = 0;
  private readonly tokens: readonly Token[];
  private readonly things: PageThings;

  constructor(tokens: readonly Token[], things: PageThings) {
    this.tokens = tokens;
    this.things = things;
  }

  /** The blocks up to the token that closes them, or to the end. */
  blocks(closing?: string): PageNode[] {
    const blocks: PageNode[] = [];
    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at++]!;
      if (token.type === closing) break;
      blocks.push(...this.block(token));
    }
    return blocks;
  }

  private block(token: Token): PageNode[] {
    switch (token.type) {
      case 'paragraph_open':
        return read_paragraph(this.line(), this.things);
      case 'heading_open': {
        const level = Math.min(Number(token.tag.slice(1)), 3);
        const words = read_line(this.line(), this.things);
        return [with_content({ type: 'heading', attrs: { level } }, words)];
      }
      case 'bullet_list_open':
        return this.bullets();
      case 'ordered_list_open':
        return [
          {
            type: 'orderedList',
            attrs: { start: Number(token.attrGet('start') ?? 1) },
            content: this.items('ordered_list_close').map(({ content }) => ({
              type: 'listItem',
              content,
            })),
          },
        ];
      case 'blockquote_open': {
        const content = this.blocks('blockquote_close');
        return [{ type: 'blockquote', content: content.length ? content : [empty_paragraph()] }];
      }
      case 'fence':
      case 'code_block': {
        const text = token.content.replace(/\n$/, '');
        const language = markdown.utils.unescapeAll(token.info).trim() || null;
        return [
          with_content(
            { type: 'codeBlock', attrs: { language } },
            text === '' ? [] : [{ type: 'text', text }],
          ),
        ];
      }
      case 'hr':
        return [{ type: 'horizontalRule' }];
      case 'table_open':
        return [this.table()];
      default:
        throw new Error(`A page cannot read "${token.type}" from Markdown.`);
    }
  }

  /** The words of a paragraph or a heading, whose opening token is read. */
  private line(): Token {
    const words = this.tokens[this.at]!;
    this.at += 2;
    return words;
  }

  private items(closing: string): { checked: boolean | undefined; content: PageNode[] }[] {
    const items = [];
    while (this.tokens[this.at]!.type !== closing) {
      const checked = this.tokens[this.at++]!.meta?.checked as boolean | undefined;
      const content = this.blocks('list_item_close');
      if (content[0]?.type !== 'paragraph') content.unshift(empty_paragraph());
      items.push({ checked, content });
    }
    this.at++;
    return items;
  }

  /** Markdown can mix to-dos and other items in one list. A page cannot, so it gets one list for each run. */
  private bullets(): PageNode[] {
    const lists: PageNode[] = [];
    for (const { checked, content } of this.items('bullet_list_close')) {
      const type = checked === undefined ? 'bulletList' : 'taskList';
      if (lists.at(-1)?.type !== type) lists.push({ type, content: [] });
      lists
        .at(-1)!
        .content!.push(
          checked === undefined
            ? { type: 'listItem', content }
            : { type: 'taskItem', attrs: { checked }, content },
        );
    }
    return lists;
  }

  private table(): PageNode {
    const rows: PageNode[][] = [];
    for (; this.tokens[this.at]!.type !== 'table_close'; this.at++) {
      const token = this.tokens[this.at]!;
      if (token.type === 'tr_open') rows.push([]);
      if (token.type === 'inline')
        rows.at(-1)!.push(with_content(empty_paragraph(), read_line(token, this.things)));
    }
    this.at++;
    const width = Math.max(...rows.map((row) => row.length));
    return {
      type: 'table',
      content: rows.map((row, index) => ({
        type: 'tableRow',
        content: Array.from({ length: width }, (_, column) => ({
          type: index === 0 ? 'tableHeader' : 'tableCell',
          content: [row[column] ?? empty_paragraph()],
        })),
      })),
    };
  }
}

/** The blocks have no ids yet: the home gives them when it saves the page. */
export function read_markdown(text: string, things: PageThings): PageDocument {
  const content = new BlockReader(markdown.parse(text, {}), things).blocks();
  return { type: 'doc', content: content.length ? content : [empty_paragraph()] };
}
