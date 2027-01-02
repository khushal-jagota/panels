import { Node, Schema } from 'prosemirror-model';
import { expect, test } from 'vitest';
import {
  page_definition,
  page_links,
  page_words,
  with_block_ids,
  write_markdown,
  type PageDocument,
  type PageMark,
  type PageNode,
  type PageThing,
  type PageThings,
} from './index.ts';
import { read_markdown } from './read_markdown.ts';

const schema = new Schema(page_definition);
const checked = (page: PageDocument): PageDocument => {
  const node = Node.fromJSON(schema, page);
  node.check();
  return page;
};

const names: Record<string, string> = {
  p1: 'Autumn [draft] *plan*',
  f1: 'beach_1.jpg',
  l1: 'Shoots',
};
const things: PageThings = {
  name_of: ({ id }) => names[id] ?? 'Deleted page',
  address_of: ({ kind, id, part }) => `#/docs/${kind}/${id}${part ? `?at=${part}` : ''}`,
  read_address: (address) => {
    const [, kind, id, part] = /^#\/docs\/(\w+)\/(\w+)(?:\?at=(\w+))?$/.exec(address) ?? [];
    return kind && id ? { kind, id, part: part ?? null } : null;
  },
};

const words = (text: string, ...marks: PageMark[]): PageNode =>
  marks.length ? { type: 'text', text, marks } : { type: 'text', text };
const paragraph = (...content: (PageNode | string)[]): PageNode => ({
  type: 'paragraph',
  content: content.map((child) => (typeof child === 'string' ? words(child) : child)),
});
const empty: PageNode = { type: 'paragraph' };
const thing = (
  type: 'thing_link' | 'thing_block',
  kind: string,
  id: string,
  { part = null, description = null }: { part?: string | null; description?: string | null } = {},
): PageNode => ({
  type,
  attrs: { kind, thing: id, part, ...(type === 'thing_block' ? { description } : {}) },
});
const link = (href: string, title: string | null = null): PageMark => ({
  type: 'link',
  attrs: { href, title },
});
const page_of = (...content: PageNode[]): PageDocument => ({ type: 'doc', content });
const item = (...content: PageNode[]): PageNode => ({ type: 'listItem', content });
const task = (is_checked: boolean, ...content: PageNode[]): PageNode => ({
  type: 'taskItem',
  attrs: { checked: is_checked },
  content,
});
const row = (type: 'tableHeader' | 'tableCell', ...cells: PageNode[]): PageNode => ({
  type: 'tableRow',
  content: cells.map((cell) => ({ type, content: [cell] })),
});
const bold: PageMark = { type: 'bold' };
const italic: PageMark = { type: 'italic' };
const strike: PageMark = { type: 'strike' };
const code: PageMark = { type: 'code' };

const samples: [PageNode[], string][] = [
  [
    [
      paragraph(
        'Call ',
        words('Mara', bold),
        ', ',
        words('not', italic),
        ' ',
        words('Tom', strike),
        ': ',
        words('a|b', code),
        ' or ',
        words('the site', link('https://example.com/a_(b)', 'Site')),
        { type: 'hardBreak' },
        'See ',
        thing('thing_link', 'page', 'p1', { part: 'b7' }),
      ),
    ],
    'Call **Mara**, _not_ ~~Tom~~: `a|b` or [the site](<https://example.com/a_(b)> "Site")\\\n' +
      'See [Autumn \\[draft\\] \\*plan\\*](#/docs/page/p1?at=b7)\n',
  ],
  [[{ type: 'heading', attrs: { level: 2 }, content: [words('Plan #1')] }], '## Plan #1\n'],
  [
    [
      {
        type: 'bulletList',
        content: [
          item(paragraph('Camera'), { type: 'bulletList', content: [item(paragraph('Lens'))] }),
          item(empty),
          item(paragraph('Light'), paragraph('Two lamps')),
        ],
      },
      { type: 'bulletList', content: [item(paragraph('Another list'))] },
    ],
    '- Camera\n  - Lens\n-\n- Light\n\n  Two lamps\n\n* Another list\n',
  ],
  [
    [
      {
        type: 'orderedList',
        attrs: { start: 9 },
        content: [item(paragraph('Nine')), item(paragraph('Ten'))],
      },
    ],
    '9. Nine\n10. Ten\n',
  ],
  [
    [
      {
        type: 'orderedList',
        attrs: { start: 1 },
        content: [item(paragraph('[x] is a variable')), item(paragraph('[ ] is empty'))],
      },
    ],
    '1. \\[x] is a variable\n2. \\[ ] is empty\n',
  ],
  [
    [{ type: 'taskList', content: [task(true, paragraph('Book')), task(false, empty)] }],
    '- [x] Book\n- [ ]\n',
  ],
  [
    [
      {
        type: 'blockquote',
        content: [paragraph('One'), { type: 'blockquote', content: [paragraph('Two')] }],
      },
    ],
    '> One\n>\n> > Two\n',
  ],
  [
    [
      {
        type: 'codeBlock',
        attrs: { language: 'ts' },
        content: [words('const a = `b`;\n\n\treturn "```";')],
      },
    ],
    '````ts\nconst a = `b`;\n\n\treturn "```";\n````\n',
  ],
  [[{ type: 'horizontalRule' }], '---\n'],
  [
    [
      {
        type: 'table',
        content: [
          row('tableHeader', paragraph('Day'), paragraph('Who | where')),
          row(
            'tableCell',
            paragraph('Monday', { type: 'hardBreak' }, 'early'),
            paragraph(thing('thing_link', 'page', 'p9')),
          ),
          row('tableCell', empty, empty),
        ],
      },
    ],
    '| Day | Who \\| where |\n| --- | --- |\n' +
      '| Monday<br>early | [Deleted page](#/docs/page/p9) |\n|  |  |\n',
  ],
  [
    [
      thing('thing_block', 'file', 'f1'),
      thing('thing_block', 'file', 'f1', { description: 'Use the signed copy' }),
      thing('thing_block', 'list', 'l1'),
    ],
    '![beach_1.jpg](#/docs/file/f1)\n\n![Use the signed copy](#/docs/file/f1)\n\n' +
      '![Shoots](#/docs/list/l1)\n',
  ],
];

test('each kind of block goes to Markdown and back with nothing lost', () => {
  for (const [blocks, markdown] of samples) {
    const page = checked(page_of(...blocks));
    expect(write_markdown(page, things)).toBe(markdown);
    expect(read_markdown(markdown, things)).toEqual(page);
  }
  const all_types = new Set<string>(['doc']);
  JSON.stringify(samples, (_, value) => {
    if (value?.type) all_types.add(value.type);
    return value;
  });
  for (const name of [...Object.keys(page_definition.nodes), ...Object.keys(page_definition.marks)])
    expect(all_types).toContain(name);
});

/** A small generator with a seed, so that a page that fails can be made again. */
function random_choices(seed: number) {
  let state = seed;
  const below = (limit: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  const one_of = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const many = <T>(most: number, make: () => T): T[] =>
    Array.from({ length: 1 + below(most) }, make);
  return { below, one_of, many };
}

function random_pages(seed: number) {
  const { below, one_of, many } = random_choices(seed);
  let count = 0;
  const signs =
    '* ** _ __ ~ ~~ ` `` ``` [ ] ( ) ]( ![ < > <br> <http://a.b> & &amp; &#35; \\ \\\\ | # ## - + = === --- 1. 2) [ ] [x] : :--- ! " \' é ß 你 😀 . , \t'.split(
      ' ',
    );
  const text = (): string =>
    many(5, () => (below(2) ? `w${count++}` : one_of(signs)) + one_of(['', '', ' ', '  '])).join(
      '',
    );
  const marks = (): PageMark[] => {
    const all = [bold, italic, strike].filter(() => below(4) === 0);
    if (below(8) === 0) all.unshift(link(one_of(['https://a.b/c d', '/x(y', '?a=1&amp;b', 'x|y'])));
    if (below(8) === 0) all.push(code);
    return all;
  };
  const line = (): PageNode[] =>
    below(8) === 0
      ? []
      : many(5, (): PageNode => {
          const kind = below(10);
          if (kind === 0) return { type: 'hardBreak' };
          if (kind === 1) return thing('thing_link', 'page', one_of(['p1', 'p2']));
          return words(text(), ...marks());
        });
  const text_block = (): PageNode => ({ type: 'paragraph', content: line() });
  const block = (depth: number): PageNode => {
    const inner = () => [
      text_block(),
      ...(depth && below(2) ? many(2, () => block(depth - 1)) : []),
    ];
    switch (below(depth ? 11 : 6)) {
      case 0:
        return { type: 'heading', attrs: { level: 1 + below(3) }, content: line() };
      case 1:
        return {
          type: 'codeBlock',
          attrs: { language: one_of([null, 'ts', 'a`b', 'x &amp; \\y']) },
          content: [words(many(3, text).join('\n'))],
        };
      case 2:
        return one_of([
          { type: 'horizontalRule' },
          thing('thing_block', 'file', 'f1', { description: one_of([null, `w${count++} [b]`]) }),
        ] satisfies PageNode[]);
      case 6:
        return { type: 'bulletList', content: many(3, () => item(...inner())) };
      case 7:
        return {
          type: 'orderedList',
          attrs: { start: below(12) },
          content: many(3, () => item(...inner())),
        };
      case 8:
        return { type: 'taskList', content: many(3, () => task(below(2) === 1, ...inner())) };
      case 9:
        return { type: 'blockquote', content: many(3, () => block(depth - 1)) };
      case 10: {
        const width = 1 + below(3);
        const cells = () => Array.from({ length: width }, text_block);
        return {
          type: 'table',
          content: [row('tableHeader', ...cells()), ...many(2, () => row('tableCell', ...cells()))],
        };
      }
      default:
        return text_block();
    }
  };
  return () => page_of(...many(4, () => block(3)));
}

/** Markdown as an agent can write it. Each word has its own number. */
function random_markdown(seed: number): string {
  const { below, one_of, many } = random_choices(seed);
  let count = 0;
  const word = () => `w${count++}z`;
  const href = () => one_of(['#/docs/file/f1', '#/docs/page/p1', `https://a.b/${word()}`, '<>']);
  const target = () => `(${href()}${below(3) ? '' : ` "${word()}"`})`;
  const inline = (depth = 2): string =>
    many(3, () => {
      const inner = () => (depth ? inline(depth - 1) : word());
      return one_of([
        word,
        word,
        () => `**${inner()}**`,
        () => `_${inner()}_`,
        () => `\`${word()}\``,
        () => `[${below(5) ? inner() : ''}]${target()}`,
        () => `![${below(5) ? inner() : ''}]${target()}`,
        () => `[${word()}]`,
        () => `<b>${word()}</b><br>`,
        () => `<https://a.b/${word()}>`,
      ])();
    }).join(one_of([' ', ' ', '', '\n', '  \n']));
  const line = () => inline().replace(/\n/g, ' ');
  const block = (depth: number): string => {
    const nested = (width: number) =>
      (depth && below(2) ? block(depth - 1) : inline()).replace(
        /\n(?=.)/g,
        `\n${' '.repeat(width)}`,
      );
    const check = () => one_of(['', '', '[x] ', '[ ] ']);
    return one_of([
      inline,
      () => `${'#'.repeat(1 + below(6))} ${line()}`,
      () => `${line()}\n===`,
      () => many(3, () => `- ${check()}${nested(2)}`).join('\n'),
      () => many(3, (): string => `${1 + below(9)}. ${check()}${nested(3)}`).join('\n'),
      () => `> ${nested(0).replace(/\n/g, '\n> ')}`,
      () => `\`\`\`${word()} ${word()}\n${word()}\n\`\`\``,
      () => `    ${word()}`,
      () =>
        `| ${line()} |\n| --- |\n${many(3, () => `| ${many(3, line).join(' | ')} |`).join('\n')}`,
      () => `[${word()}]: https://a.b/${word()} "${word()}"`,
      () => `<div>${word()}</div>`,
    ])();
  };
  return many(4, () => block(2)).join('\n\n');
}

const name_of = things.name_of;
/** Markdown joins spaces at the ends of lines, so they do not count. */
const shown_words = (page: PageDocument): string[] =>
  page_words(page, name_of)
    .map(({ text }) => text.replace(/\s+/g, ' ').trim())
    .filter((text) => text !== '');

test('random pages lose no word and no sign, and come back as the same Markdown', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const page = checked(random_pages(seed)());
    const markdown = write_markdown(page, things);
    const read = checked(read_markdown(markdown, things));
    expect(shown_words(read), `seed ${seed}:\n${markdown}`).toEqual(shown_words(page));
    expect(write_markdown(read, things), `seed ${seed}`).toBe(markdown);
  }
});

test('random Markdown keeps each word, also where a page has no form for it', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const source = random_markdown(seed);
    const page = checked(read_markdown(source, things));
    const held = JSON.stringify(page);
    for (const word of source.match(/w\d+z/g) ?? [])
      expect(held, `seed ${seed}: ${word}\n${source}`).toContain(word);
    for (const check of source.match(/^\d+\. \[x\] w\d+z/gm) ?? [])
      expect(shown_words(page).join('\n'), `seed ${seed}`).toContain(check.replace(/^\d+\. /, ''));
    const again = read_markdown(write_markdown(page, things), things);
    expect(shown_words(again), `seed ${seed}:\n${source}`).toEqual(shown_words(page));
  }
});

test('Markdown that a page cannot hold as it is still keeps its words', () => {
  const source = `Title here
==========

###### Deep

| a | b |
| - | - |
| c | d | e **f** |
| g |

[unused]: https://example.com/x "Words"

<div>inside *html*</div>

- [ ] to-do
- plain
- # heading in an item

![A sketch](https://example.com/s.png) and [own words](#/docs/page/p1) ![x](#/docs/file/f1) after

[bad](javascript:alert(1))

[](<> "only a title") and ![](<> "only a caption")

${'> '.repeat(120)}deep down
`;
  const page = checked(read_markdown(source, things));
  const text = shown_words(page).join('\n');
  for (const word of [
    'Title here',
    'Deep',
    'e f',
    '[unused]: https://example.com/x "Words"',
    '<div>inside html</div>',
    'to-do',
    'plain',
    'heading in an item',
    'A sketch and own words',
    'beach_1.jpg x',
    'after',
    '[bad](javascript:alert(1))',
    'only a title and only a caption',
    'deep down',
  ])
    expect(text).toContain(word);
  expect(page.content.map(({ type }) => type)).toEqual(
    expect.arrayContaining(['taskList', 'bulletList', 'thing_block']),
  );
});

test('a link names the block where it stands, and a block keeps its id', () => {
  let count = 0;
  const new_id = () => `n${++count}`;
  const source =
    'See [Autumn \\[draft\\] \\*plan\\*](#/docs/page/p1)\n\n![x](#/docs/file/f1)\n\n- [my **own** words](#/docs/page/p2?at=b3) [out](https://example.com)\n';
  const page = with_block_ids(read_markdown(source, things), new_id);
  const thing_at = (kind: string, id: string, part: string | null = null): PageThing => ({
    kind,
    id,
    part,
  });
  expect(page_links(page, things.read_address)).toEqual([
    { block: 'n1', to: thing_at('page', 'p1') },
    { block: 'n2', to: thing_at('file', 'f1') },
    { block: 'n3', to: thing_at('page', 'p2', 'b3') },
  ]);
  expect(page_words(page, name_of).map(({ block }) => block)).toEqual(['n1', 'n2', 'n3']);
  const copied = { ...page, content: [...page.content, page.content[0]!] };
  const ids = with_block_ids(copied, new_id).content.map((block) => block.attrs?.id);
  expect(ids).toEqual(['n1', 'n2', undefined, 'n4']);
});

test('a page refuses a link that runs a script', () => {
  const page = page_of(paragraph(words('press', link('java\nscript:alert(1)'))));
  expect(() => Node.fromJSON(schema, page).check()).toThrow('A page cannot hold this link.');
});
