import type { Component } from "svelte";
import type { PageThing, PageThings } from "../../../../server/shared/page_blocks/index.ts";

export type { PageDocument, PageThing, PageThings } from "../../../../server/shared/page_blocks/index.ts";

/** What stands around the text hands this in. So the text knows no name, no file and no list. */
export interface PageWordsHost {
  things: PageThings;
  /** The live name of a thing in a line. It opens the thing by itself. */
  ThingLink: Component<{ thing: PageThing }>;
  /** A file or a list that stands in the page. `showAsLink` puts a link in its place. */
  ThingBlock: Component<{ thing: PageThing; description: string | null; showAsLink: (() => void) | undefined }>;
  open(thing: PageThing): void;
  /** "/" offers a page, a list or a file only if it is handed in. The window makes the id of a new page or list. */
  newPage?(): PageThing;
  newList?(): PageThing;
  /** An error says in words why the home did not take the file. The page shows them. */
  keepFile?(file: File): Promise<PageThing>;
}

/** One line of a small menu. */
export interface MenuRow {
  id: string;
  name: string;
  icon?: IconName;
  run: () => void | Promise<void>;
  danger?: boolean;
  /** Starts a new group. */
  line?: boolean;
}

export type IconName =
  | "text" | "todo" | "h1" | "h2" | "bullets" | "numbers" | "list" | "page" | "file" | "table" | "quote" | "code" | "line"
  | "bold" | "italic" | "strike" | "plus" | "grip" | "copy" | "bin" | "side" | "more" | "check" | "close";
