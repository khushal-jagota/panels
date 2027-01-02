# Pages and lists

The notebook holds pages, labels and lists. Each row of a list is a page, so one page can stand in many lists without a copy. A person or a company is a page with a label. No label and no list is special in the code.

**No call gives an answer yet.** The screen shows invented pages in the same form (`web/src/lib/notebook/invented.svelte.ts`).

- [`server/shared/notebook.ts`](../server/shared/notebook.ts): all that the home and the screens both use. What stands in the notebook, each change, each question and its answer.
- [`server/notebook/index.ts`](../server/notebook/index.ts): the one door for other parts of the home. What they call, and what they hand in.

The text of a page is a [module of its own](page-text.md).

## A change

Each change goes through the one way in of [Things](things.md), with the writer `notebook`. `NotebookChange` is the type of each one. A wrong one does not compile.

- **One change changes one property of one thing.** `about` names the thing, and its `field` names the property. `saw` and `wants` hold what stands there. Examples: `name` of a page, `value:<field>` of a page, `list:<list>` of a page, `column:<field>` of a list, `choice:<choice>` of a field, `width:<field>` of a view.
- **To make something, `field` is null** and `wants` holds all of it. A new row is one change: `NewPage` names its lists and its first values. So no page is left over without its row.
- **A screen makes the id** of each thing that it adds, also of a field, a view or a choice. So changes of one call can use each other: a new choice and the value that takes it, or a new page and the link to it. Put the one that makes the id first. An agent leaves the id out.
- **That holds only for changes of the writer `notebook`.** If another writer needs the new page, such as for its text or a tie, it takes two calls with the same act.
- **To move something, name what comes after it** (`before`). What stands there has an `order`, a text that sorts. Give that back as `saw`.
- A page or a list goes into the bin with a change of Things. A field has `deleted`, keeps its values and can come back.

## Values

- **A value stays as it was written.** `value` is what stands there, and `means` is how the type of the field reads it. A screen shows `means` and gives `value` back as `saw`. `does_not_fit` shows the old words.
- **A new type of a field changes no value.** So its undo is exact. If the new type is `choice`, the home makes the choices from the words that stand there.
- **There is one type for links,** and it takes any thing. If it is narrowed to a list, that list gets a field `link_back` with the same links. They are stored once.
- **A change of links adds and takes out single links.** The home compares `saw` and `wants`, adds what is new and takes out what is gone. All other links stay. So two people can each add a link at the same time, and each can undo only their own. This holds on both sides.
- **A field with `list_id` null is a fact of the page.** Each list can show it. "Use it in every list" changes only `list_id`.
- **Send a change of a value to the `writer` that the field names.** For most fields it is `notebook`. For "works at" it is the part that gives the values, and the change has the same form. If it is null, the field is only to read.
- **A field of the type money has one currency.** A new one starts with euros, and a column of a CSV file starts with the one of its signs. "$1,200" in a field with euros does not fit: it shows as written and no sum counts it.

## Marks for other parts

A field of the type `link` has `brings_messages`. The notebook keeps the mark and does not know what it does. `message_links` gives the links of these fields, from a page or to it. So no label and no list is special here.

## A question from a window

`notebook_request` makes the request for each read. It puts a long question into the body, so no other code builds an address here.

## Rows

`rows` gives only the rows that a window shows, with the totals over all that pass the filters. The question names the filters and the sort, and not a view. So a screen can ask at once, before the change of the view is saved.

Some values move on when nobody changes anything, such as the next day of a series. `holds_until` is the earliest of these times over all pages of the question, not only those in the window. Ask again then.

## What other parts hand in

- **A given field**, such as "last contact". It gives a value for each page, and until when it holds. The notebook shows, sorts and filters it like any other. An empty value can also hold only until a time.
- **Linked dates**, for the kind `event`. A `linked_date` field shows the date of the thing in the field that it follows. The notebook stores none of these dates. It picks the next one, or the last one if all are over.
- **`days_changed`**, which hears in the same write that a date with "Remind me on the day" changed. The other part then asks `marked_days`. The notebook sends no reminder.

## On the screen

`web/src/lib/notebook/index.ts` is the one door of the list of pages and, later, of the page. `npm run check` refuses each other file of the folder.

- **The list of pages comes up out of the dock** with the icon "Docs and files". It stays from page to page. It goes down on its icon, for More and for a page outside the notebook. Escape does not close it. A link from elsewhere lights the icon and does not bring the list up. Back brings it up again if it stood open there.
- **Each act shows at once.** `tree.ts` puts the changes that the home does not have yet on top of its last answer. So a new, a moved and a deleted page need no state of their own.
- **A page that the home refused stays** in the list with a mark and the reason. A right click saves it as a page of its own, with a new id and its words, or throws it away. A refused move goes back, and the line under the row says why.
- **Folded pages are asked for one level ahead,** so a page opens at once.
- **People** stands there while its label or a list with that label is there. A person can delete the label. Then no new list of people is offered, because it would get a label that is gone.
- **A label is a setting and no thing.** All pages with one label stand at `#/docs/label/<id>`, a path of the screen alone that `place.ts` makes and reads.
- The list scrolls to the page that opens.
- `home.ts` holds all that the notebook asks of the home. The real calls take the place of the invented ones there.

_Last verified: 2027-01-02._
