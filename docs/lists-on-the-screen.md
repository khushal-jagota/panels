# Lists on the screen

How a list and its values show and how a person changes them. The board and the calendar view come next, in the same module. What a page, a field, a view and a value are stands in [Pages and lists](notebook.md).

**No screen uses it yet.**

## One value

`FieldValue` shows one field of one page and lets a person change it. A page shows its facts with it, and a list shows its cells with it.

| It gets | What it is |
|---|---|
| `pageId`, `field`, `value` | As the home gives them. An empty field has no value. Key the component by page and field, because it holds a change that is on its way |
| `place` | `fact` beside its name on a page, `line` with the name of the field before it, or `table` |
| `host` | What the place around it knows: how to send a change, and the names of things. The same one serves all values of a screen |
| `label` | For a screen reader, such as "Stage of Joey Tan" |
| `readOnly` | For a page in the Bin and for an older version |

- **Words, numbers, money, mail and phone** open a field in place. Enter or a press elsewhere takes the words, and Escape leaves the value as it was.
- **A date** opens the small month, which also takes typed dates. **A choice** opens a menu that finds and adds. **A check** changes with one press.
- **A link** opens the thing. A press beside it opens a menu that finds things by name. If the field is narrowed to a list, the menu can make a new page there. A right click on a link opens it or takes it out.
- **A value that does not fit its type** shows as it was written.
- **A field that nobody can change here** only shows. That is a field without a writer, a date of a linked event, or a value that its part does not give for a change.

## A change

- **It shows in the first frame.** `meaning_of` in `server/shared/field_types.ts` reads the typed words, and the home uses the same function. The edit stays until the home gives another value than before. Then it is gone, so an undo cannot bring it back.
- **What is new goes in the same act.** That is the choice or the page that the value takes. If another part writes the value, the new page goes first, in a call of its own.
- **If the writer stops the change, the value asks in its place.** It shows the choices of the writer, or why the change did not go in. Typed words stay until the person decides. The question takes the focus only from the value itself, so it disturbs nobody who types elsewhere. Until there is an answer, the value has a ring, and a press opens the question again.

## A list

`ListView` shows one list as a table, with its views, filters, sorting, totals and all menus.

| It gets | What it is |
|---|---|
| `of` | The list, or a label with all its pages. Key the component by it |
| `place` | Where it stands, such as the id of the page. Each place remembers the last view of each person, in `/api/last-views` |
| `size` | `whole` on its own page, under its name, or `in_text` in the text of a page, with its name and the first ten rows |
| `host` | As for a value, and also what waits in this browser, the icon and the address of a page, the kinds for a link field, and the way into the Bin |
| `readOnly`, `ontakeoff` | For the Bin and an older version, and to take the list off the page where it stands |

- **It asks the home only for the rows that the window shows,** and for some more on both sides. The page around it scrolls. Shift chooses a range also over rows that are not loaded.
- **All that a person does shows at once.** `withChanges.ts` puts the changes that wait over the answer of the home. They go when an answer holds them. A new page that the home refuses stays as a row with the reason.
- **No row moves under the pointer.** While the pointer or an open field is in the rows, each row keeps its place and only its values change. The new order comes when the pointer leaves.
- **Some values move on by themselves.** The list asks again at the time that the answer names. It looks at the clock every few seconds, because a timer stands still while the computer sleeps.
- **A filter counts while somebody works on it,** and goes to the home as one change when its card closes.
- **A field that links** goes to anything, one kind or one list. A fact can not be narrowed to a list, because that list needs one list on the other side. `linkFieldLine` is the place where another part adds one line to the menu of such a field.
- **A date can come from what stands in a field that links.** "Comes from" in its menu says which one.
- **If the home does not take a change,** the reason stands under the rows.
- A page with room beside its text sets `--list-bleed`, and a wide table then runs to the edge. The box to choose a row needs 28 px at the left.

## Code

- `web/src/lib/lists/`: the module. Import only its `index.ts`.
- `contracts.ts`: what the place around it hands in.
- `openList.svelte.ts`: the state of one open list and all that a person does to it. `home.ts` has its questions, and `waiting.svelte.ts` what is on its way.
- `ListView.svelte` is the frame with the views and the tools, and `ListTable.svelte` the rows and columns.
- `valueEdit.svelte.ts`: one change from the press until the home has it.

_Last verified: 2027-01-02._
