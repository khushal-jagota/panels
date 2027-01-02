import type { PageMarkName, PageNodeName } from './contracts.ts';

type Attributes = Record<string, any>;
type DomShape = readonly [string, ...any[]];

interface AttributeDefinition {
  default?: unknown;
  validate?: string | ((value: unknown) => void);
}

interface DomRule {
  tag: string;
  priority?: number;
  preserveWhitespace?: 'full';
  attrs?: Attributes;
  getAttrs?: (element: HTMLElement) => Attributes | false;
}

interface NodeDefinition {
  content?: string;
  group?: string;
  marks?: string;
  inline?: boolean;
  atom?: boolean;
  code?: boolean;
  defining?: boolean;
  isolating?: boolean;
  selectable?: boolean;
  draggable?: boolean;
  linebreakReplacement?: boolean;
  /** `prosemirror-tables` finds the parts of a table by this. */
  tableRole?: string;
  attrs?: Record<string, AttributeDefinition>;
  parseDOM?: DomRule[];
  toDOM?: (node: { attrs: Attributes }) => DomShape;
}

interface MarkDefinition {
  inclusive?: boolean;
  attrs?: Record<string, AttributeDefinition>;
  parseDOM: DomRule[];
  toDOM: (mark: { attrs: Attributes }) => DomShape;
}

/** Browsers ignore spaces and control characters inside a scheme, so they go before the test. */
export function is_safe_href(href: string): boolean {
  return !/^(?:javascript|vbscript|data|file):/i.test(href.replace(/[\u0000-\u0020]/g, ''));
}

const block_id = { id: { default: null, validate: 'string|null' } };
const id_to_dom = (attrs: Attributes) => (attrs.id === null ? {} : { 'data-block-id': attrs.id });
const id_from_dom = (element: HTMLElement) => ({ id: element.getAttribute('data-block-id') });

const thing_attributes = {
  kind: { validate: 'string' },
  thing: { validate: 'string' },
  part: { default: null, validate: 'string|null' },
};
const thing_to_dom = (attrs: Attributes) => ({
  'data-thing-kind': attrs.kind,
  'data-thing': attrs.thing,
  ...(attrs.part === null ? {} : { 'data-thing-part': attrs.part }),
});
const thing_from_dom = (element: HTMLElement) => ({
  kind: element.getAttribute('data-thing-kind'),
  thing: element.getAttribute('data-thing'),
  part: element.getAttribute('data-thing-part'),
});

/** `prosemirror-tables` needs these on each cell. A page has no merged cells, so they stay as they are. */
const cell_attributes = {
  colspan: { default: 1, validate: 'number' },
  rowspan: { default: 1, validate: 'number' },
  colwidth: { default: null },
};

/**
 * Saved steps name these nodes and attributes. So this only grows: a page of any age must still open.
 * The names are those of Tiptap, whose commands look for them.
 */
const nodes: Record<PageNodeName, NodeDefinition> = {
  doc: { content: 'block+' },
  paragraph: {
    group: 'block',
    content: 'inline*',
    attrs: block_id,
    parseDOM: [{ tag: 'p', getAttrs: id_from_dom }],
    toDOM: ({ attrs }) => ['p', id_to_dom(attrs), 0],
  },
  heading: {
    group: 'block',
    content: 'inline*',
    defining: true,
    attrs: { ...block_id, level: { default: 1, validate: 'number' } },
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
      tag: `h${level}`,
      getAttrs: (element) => ({ ...id_from_dom(element), level: Math.min(level, 3) }),
    })),
    toDOM: ({ attrs }) => [`h${attrs.level}`, id_to_dom(attrs), 0],
  },
  bulletList: {
    group: 'block list',
    content: 'listItem+',
    parseDOM: [{ tag: 'ul' }],
    toDOM: () => ['ul', 0],
  },
  orderedList: {
    group: 'block list',
    content: 'listItem+',
    attrs: { start: { default: 1, validate: 'number' } },
    parseDOM: [
      { tag: 'ol', getAttrs: (element) => ({ start: (element as HTMLOListElement).start }) },
    ],
    toDOM: ({ attrs }) => ['ol', attrs.start === 1 ? {} : { start: attrs.start }, 0],
  },
  listItem: {
    content: 'paragraph block*',
    defining: true,
    parseDOM: [{ tag: 'li' }],
    toDOM: () => ['li', 0],
  },
  taskList: {
    group: 'block list',
    content: 'taskItem+',
    parseDOM: [{ tag: 'ul[data-type="taskList"]', priority: 51 }],
    toDOM: () => ['ul', { 'data-type': 'taskList' }, 0],
  },
  taskItem: {
    content: 'paragraph block*',
    defining: true,
    attrs: { checked: { default: false, validate: 'boolean' } },
    parseDOM: [
      {
        tag: 'li[data-type="taskItem"]',
        priority: 51,
        getAttrs: (element) => ({ checked: element.getAttribute('data-checked') === 'true' }),
      },
    ],
    toDOM: ({ attrs }) => [
      'li',
      { 'data-type': 'taskItem', 'data-checked': String(attrs.checked) },
      0,
    ],
  },
  blockquote: {
    group: 'block',
    content: 'block+',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },
  codeBlock: {
    group: 'block',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    attrs: { ...block_id, language: { default: null, validate: 'string|null' } },
    parseDOM: [
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: (element) => ({
          ...id_from_dom(element),
          language: element.getAttribute('data-language'),
        }),
      },
    ],
    toDOM: ({ attrs }) => [
      'pre',
      {
        ...id_to_dom(attrs),
        ...(attrs.language === null ? {} : { 'data-language': attrs.language }),
      },
      ['code', 0],
    ],
  },
  horizontalRule: {
    group: 'block',
    attrs: block_id,
    parseDOM: [{ tag: 'hr', getAttrs: id_from_dom }],
    toDOM: ({ attrs }) => ['hr', id_to_dom(attrs)],
  },
  table: {
    group: 'block',
    content: 'tableRow+',
    isolating: true,
    tableRole: 'table',
    attrs: block_id,
    parseDOM: [{ tag: 'table', getAttrs: id_from_dom }],
    toDOM: ({ attrs }) => ['table', id_to_dom(attrs), ['tbody', 0]],
  },
  tableRow: {
    content: '(tableCell | tableHeader)*',
    tableRole: 'row',
    parseDOM: [{ tag: 'tr' }],
    toDOM: () => ['tr', 0],
  },
  /** One paragraph, because a row of a Markdown table is one line. */
  tableHeader: {
    content: 'paragraph',
    isolating: true,
    tableRole: 'header_cell',
    attrs: cell_attributes,
    parseDOM: [{ tag: 'th' }],
    toDOM: () => ['th', 0],
  },
  tableCell: {
    content: 'paragraph',
    isolating: true,
    tableRole: 'cell',
    attrs: cell_attributes,
    parseDOM: [{ tag: 'td' }],
    toDOM: () => ['td', 0],
  },
  /** A file or a list that stands in the page itself. The description holds words of the writer. */
  thing_block: {
    group: 'block',
    atom: true,
    draggable: true,
    attrs: {
      ...block_id,
      ...thing_attributes,
      description: { default: null, validate: 'string|null' },
    },
    parseDOM: [
      {
        tag: 'div[data-thing]',
        getAttrs: (element) => ({
          ...id_from_dom(element),
          ...thing_from_dom(element),
          description: element.getAttribute('data-description'),
        }),
      },
    ],
    toDOM: ({ attrs }) => [
      'div',
      {
        ...id_to_dom(attrs),
        ...thing_to_dom(attrs),
        ...(attrs.description === null ? {} : { 'data-description': attrs.description }),
      },
    ],
  },
  text: { group: 'inline' },
  hardBreak: {
    group: 'inline',
    inline: true,
    selectable: false,
    linebreakReplacement: true,
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },
  /** A link that shows the live name. It holds no name, because not each reader can see that name. */
  thing_link: {
    group: 'inline',
    inline: true,
    atom: true,
    draggable: true,
    attrs: thing_attributes,
    parseDOM: [{ tag: 'a[data-thing]', priority: 51, getAttrs: thing_from_dom }],
    toDOM: ({ attrs }) => ['a', thing_to_dom(attrs)],
  },
};

const marks: Record<PageMarkName, MarkDefinition> = {
  link: {
    inclusive: false,
    attrs: {
      href: {
        validate: (href) => {
          if (typeof href !== 'string' || !is_safe_href(href))
            throw new RangeError('A page cannot hold this link.');
        },
      },
      title: { default: null, validate: 'string|null' },
    },
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs: (element) => {
          const href = element.getAttribute('href') ?? '';
          return is_safe_href(href) && { href, title: element.getAttribute('title') };
        },
      },
    ],
    toDOM: ({ attrs }) => [
      'a',
      { href: attrs.href, ...(attrs.title === null ? {} : { title: attrs.title }) },
      0,
    ],
  },
  bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
  strike: {
    parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }],
    toDOM: () => ['s', 0],
  },
  italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
  code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
};

/** `new Schema(page_definition)` gives the schema of ProseMirror. */
export const page_definition = { nodes, marks };
