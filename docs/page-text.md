# The text of a page

The notebook is being built. No screen uses it yet. This page says what stands in the code now.

## What a page can hold

`server/shared/page_blocks/` holds the one definition of a page: text, headings, lists, to-dos, quotes, code, lines, small tables, links, and things that stand in the page, such as a file or a list. The editor, the home and the agents all use it. Other code imports two files of it:

- `index.ts` needs no package, so a window can load it at once. `page_definition` makes the ProseMirror schema. `write_markdown` gives a page as Markdown. `page_words` gives the words of each block, and `page_links` the links to other things, each with the id of its block.
- `read_markdown.ts` turns Markdown into a page. It needs the package `markdown-it`.

The definition knows no kind of thing, no name and no address. The caller hands these in as `PageThings`. So the name of a thing is always the live one, and the saved page never holds it.

Rules for a change:

- **The definition only grows.** Saved pages name its nodes and attributes, and each old page must still open.
- **No word gets lost between a page and Markdown.** The test writes random pages to Markdown and reads them back. What Markdown cannot say, such as the id of a block, an empty line between blocks or spaces at the end of a line, does not come back.
- **`![name](address)` is a thing that stands in the page, and `[name](address)` is a link to it.** If the words of a link are not the name of the thing, somebody chose them, so they stay as words with a link. In `![words](address)` they stay as the description of the thing.

## How the text is saved

A page is the ordered list of its saved steps. A step is one small change, such as a typed letter or a dragged block. Each save keeps who made it, when, and the act to which it belongs. A saved row never changes. The page is what all steps together make, and a full copy from time to time only makes a read faster.

**This is a decision that the User is fine to move away from.** The other way was a data type that merges by itself, such as Loro. We move if words get lost in real use, or if the upkeep costs too much. These rules keep the move possible:

- `server/page_words/index.ts` is the one door. No other part reads the saved steps, and `server/tools/native_style.ts` refuses an import of another file of the folder.
- The old steps and the code that reads them stay.
- A window can always say what the home does not have yet (`steps_to_send`), so it can send this before a switch.

### How the words of several writers come together

`server/shared/page_steps/` holds this, for the home and for each window.

1. A window shows a change at once and sends it with the **place** where the window stands. A place is the id of the newest save that it has. Each change belongs to an act, which the editor names (`act_of`), so that an undo can take back one piece of typing.
2. The home takes the steps only if nobody else wrote after this place. So all steps have one order. If not, the answer is `changed_since`. A window can send several acts in a row from one place: `after_mine` says how many steps go before, so the home sees if one is missing.
3. The window gets the saves of the others, puts them under its own unsent steps (`receive` in `window_line.ts`), and sends again. Until the home answers, the change is not saved.

Two changes can take out each other's words, such as when one person writes in a paragraph that another one deletes. Then the words come back: in their line if it still stands, else as a paragraph of their own. The rule is: **a word goes only if somebody who saw it took it out.** `signs.ts` follows each letter through all steps to know this, and does not compare texts.

After a reload, a window can take up the unsent steps that it stored. It opens the page `from` their place, and uses their `client` again. If not, steps that the home already has come in twice. Undo goes by act, so a local undo such as `prosemirror-history` does not fit here.

A drag is one step that names the block and its new place (`MoveStep`). So words that somebody writes in the block at the same time go along.

The random tests in both folders let four windows write at the same time, with and without a connection. They fail if a word is lost.

### What an agent writes

An agent sends the whole new text as Markdown, or one piece of text and what comes in its place. It says at which place it read the page. Only the lines that differ change, and the others keep their ids. If somebody changed one of these lines since, nothing goes in and the answer is `changed_since`. Changes in other lines do not matter.

### What other parts call

- `page_words_writer`: the writer that the part for pages hands to [Things](things.md). It takes the steps of a window or the text of an agent. There is no other way to save.
- `read_page`: the page now, or at an older place. It takes who looks.
- The live subscription `page_words`, with `page` and, for a window that has the text already, `place`. It sends `page` once and then `saves`, each with who made it. With `from` in place of `place`, `page` is the text at that older place. If the home does not know the place, for example after a restore from a copy, it sends `page` again.

**Not there yet:** to take out what one act wrote, versions, and the call from a screen, which waits for the way in of Things.

_Last verified: 2027-01-02._
