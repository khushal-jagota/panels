# The text of a page

The notebook is being built. No screen uses it yet. This page says what stands in the code now.

## What a page can hold

`server/shared/page_blocks/` holds the one definition of a page: text, headings, lists, to-dos, quotes, code, lines, small tables, links, and things that stand in the page, such as a file or a list. The editor, the home and the agents all use it. Other code imports two files of it:

- `index.ts` needs no package, so a window can load it at once. `page_definition` makes the ProseMirror schema. `write_markdown` gives a page as Markdown. `page_words` gives the words of each block, and `page_links` the links to other things, each with the id of its block. `with_block_ids` gives each block an id.
- `read_markdown.ts` turns Markdown into a page. It needs the package `markdown-it`.

The definition knows no kind of thing, no name and no address. The caller hands these in as `PageThings`. So the name of a thing is always the live one, and the saved page never holds it.

Rules for a change:

- **The definition only grows.** Saved pages name its nodes and attributes, and each old page must still open.
- **No word gets lost between a page and Markdown.** The test writes random pages to Markdown and reads them back. What Markdown cannot say, such as the id of a block, an empty line between blocks or spaces at the end of a line, does not come back.
- **`![name](address)` is a thing that stands in the page, and `[name](address)` is a link to it.** If the words of a link are not the name of the thing, somebody chose them, so they stay as words with a link. In `![words](address)` they stay as the description of the thing.

## The editor

`web/src/lib/pageWords/` is the text of a page in a window. Other code imports only its `index.ts`, and `web/scripts/check-module-doors.mjs` refuses anything else. The other files can change without notice, also the editor library (Tiptap).

- **`PageWords`** shows the text and lets a person write in it. `form="page"` is a whole page. `form="block"` is a block on the page of a Manager: it has no handle beside the lines, and a long one is folded. With `readonly`, nobody can write in it.
- **`PageMenu`** is the menu "…" of a page. It has "Copy as Markdown" and takes more rows from the caller.
- **`PageWordsHost`** is what the editor needs from the app: the names and the addresses of things, two components that draw a thing in a line and as a block, a way to open a thing, and three ways to make one (`newPage`, `newList`, `keepFile`). If the app leaves one of these three out, the editor does not offer it.

`PageWords` does not save yet. It takes `text` once, at the start, and calls `onchange` with the whole page. Both go away when it reads from the home and saves there.

Rules for a change:

- **The editor takes its structure from `page_definition`** (`schemaSpec`). The extensions of Tiptap add only keys, looks and commands. So a window and the home always read the same page.
- **To open a page changes nothing in it.**
- **A cell holds one paragraph,** because a row of a Markdown table is one line. More blocks in a pasted cell become lines of that paragraph. Enter in a cell starts a new line.
- **All that comes in goes through `intake.ts`,** and no word of a paste gets lost.
- **All moves of a block go through `moveBlock.ts`.**
- **Nothing floats over the page to tell something.** A file that is not saved says so at its place in the text.
