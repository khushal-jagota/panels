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
