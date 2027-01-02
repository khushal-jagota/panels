/** A thing that a page can name: another page, a list, a file, an event. The part is one place in it. */
export interface PageThing {
  kind: string;
  id: string;
  part: string | null;
}

/** What a page must ask about things. The caller hands it in, so a page knows no kind and no address. */
export interface PageThings {
  name_of(thing: PageThing): string;
  address_of(thing: PageThing): string;
  /** Null for an address that leads to no thing of ours. */
  read_address(address: string): PageThing | null;
}

export type PageMarkName = 'link' | 'bold' | 'strike' | 'italic' | 'code';

export interface PageMark {
  type: PageMarkName;
  attrs?: Record<string, unknown>;
}

export type PageBlockName =
  | 'paragraph'
  | 'heading'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'codeBlock'
  | 'horizontalRule'
  | 'table'
  | 'thing_block';

export type PageNodeName =
  | 'doc'
  | PageBlockName
  | 'listItem'
  | 'taskItem'
  | 'tableRow'
  | 'tableHeader'
  | 'tableCell'
  | 'text'
  | 'hardBreak'
  | 'thing_link';

/** The JSON form of a ProseMirror node, which the editor and the home both read. */
export interface PageNode {
  type: PageNodeName;
  attrs?: Record<string, unknown>;
  content?: PageNode[];
  marks?: PageMark[];
  text?: string;
}

export interface PageDocument extends PageNode {
  type: 'doc';
  content: PageNode[];
}

export interface PageBlockWords {
  block: string | null;
  text: string;
}

export interface PageLink {
  block: string | null;
  to: PageThing;
}
