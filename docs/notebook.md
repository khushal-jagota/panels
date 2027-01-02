# Pages and lists

The notebook holds pages, labels and lists. Each row of a list is a page, so one page can stand in many lists without a copy. A person or a company is a page with a label. No label and no list is special in the code.

**Built so far:** pages, the tree, labels, the facts of a page, and the search for the page of an address. **Not built yet:** lists, rows, views, fields that link, and what other parts hand in. A change or a question about those gives an error. No screen uses the notebook yet.

- [`server/shared/notebook.ts`](../server/shared/notebook.ts): all that the home and the screens both use. What stands in the notebook, each change, each question and its answer.
- [`server/notebook/index.ts`](../server/notebook/index.ts): the one door for other parts of the home. What they call, and what they hand in.
- [`server/shared/field_types.ts`](../server/shared/field_types.ts): how each type of field reads a value. A screen uses it too, so a typed value looks right before the home answers.

Inside `server/notebook/`, `writer.ts` takes each change, and `changes/` has one file for each kind of thing. `reads.ts` answers the questions. Only `data/` has SQL.

The text of a page is a [module of its own](page-text.md).

## A change

Each change goes through the one way in of [Things](things.md), with the writer `notebook`. `NotebookChange` is the type of each one. A wrong one does not compile.

- **One change changes one property of one thing.** `about` names the thing, and its `field` names the property. `saw` and `wants` hold what stands there. Examples: `name` of a page, `value:<field>` of a page, `list:<list>` of a page, `column:<field>` of a list, `choice:<choice>` of a field, `width:<field>` of a view.
- **To make something, `field` is null** and `wants` holds all of it. A new row is one change: `NewPage` names its lists and its first values. So no page is left over without its row.
- **A screen makes the id** of each thing that it adds, also of a field, a view or a choice. So changes of one call can use each other: a new choice and the value that takes it, or a new page and the link to it. Put the one that makes the id first. An agent leaves the id out.
- **That holds only for changes of the writer `notebook`.** If another writer needs the new page, such as for its text or a tie, it takes two calls with the same act.
- **To move something, name what comes after it** (`before`). What stands there has an `order`, a text that sorts. Give that back as `saw`.
- A page or a list goes into the bin with a change of Things. A field has `deleted`, keeps its values and can come back.

- **Something that is gone stops alone,** as `changed_since` with null. What the notebook refuses, such as a page inside itself, stops the whole call. In an undo or a Restore it only stays, and the rest goes back.
- **Restore leaves the name of a page and its mail addresses and numbers.** Undo takes them back.
- The undo of making takes a page away only if it stands as somebody made it, and no page stands in it.

## The tree and labels

- **The tree leaves out a page at the top that has a label and no pages inside.** It stands in the list of its label. There can be very many people, and the tree never reads them. With 100,000 pages it takes about 2 ms.
- **A label can be deleted,** also the first two. Its pages keep the id and show no label. When the label comes back, they have it again, except a page that got another one since.
- `FIRST_LABELS` and `FIRST_FACTS` are the ids of the rows that each home starts with. They stay the same after a new name. A part that makes a page with one of them asks first if the label is there.
- After two pages became one, a read with the old id gives the one that stays. Its inner pages stand in that one. Each page keeps its own values, and the part that joins two pages moves them.
- **If a page becomes one with a page deep inside it,** the one that stays stands at the top, and the pages that were between them stand in it.
- A label is a setting, so it has no address and is not in `THING_KINDS`. The list of all pages with a label is a view of the screen, which builds its own path.

## Values

- **A value stays as it was written.** `value` is what stands there, and `means` is how the type of the field reads it. A screen shows `means` and gives `value` back as `saw`. `does_not_fit` shows the old words.
- **A new type of a field changes no value.** So its undo is exact. If the new type is `choice`, the home makes the choices from the words that stand there.
- **There is one type for links,** and it takes any thing. If it is narrowed to a list, that list gets a field `link_back` with the same links. They are stored once.
- **A change of links adds and takes out single links.** The home compares `saw` and `wants`, adds what is new and takes out what is gone. All other links stay. So two people can each add a link at the same time, and each can undo only their own. This holds on both sides.
- **A field with `list_id` null is a fact of the page.** Each list can show it. "Use it in every list" changes only `list_id`.
- **Send a change of a value to the `writer` that the field names.** For most fields it is `notebook`. For "works at" it is the part that gives the values, and the change has the same form. If it is null, the field is only to read.
- **A field of the type money has one currency.** A new one starts with euros, and a column of a CSV file starts with the one of its signs. "$1,200" in a field with euros does not fit: it shows as written and no sum counts it.

- **Words that name a choice become that choice,** so they follow it to a new name. Words from before the type was `choice` stay words, and the choice made from them knows them.
- `since` is the time of the last change. For a choice, `reached` has the newest time for each one, and an undo takes back what its act reached.
- A date fits only as `2027-01-12`. Numbers fit in the English and the German way of writing them.

## Finding the page of an address

`pages_with` takes a mail address or a number in each way of writing it and looks only in fields of the types mail and phone. A number without a country has no key, so it finds nothing. `contact_key` stands beside each value and is written with it.

## Marks for other parts

A field of the type `link` has `brings_messages`. The notebook keeps the mark and does not know what it does. `message_links` gives the links of these fields, from a page or to it. So no label and no list is special here.

## A question from a window

`notebook_request` makes the request for each read. It puts a long question into the body, so no other code builds an address here.

An open window hears of a change through the [revision check](live-updates.md): the path of a read is its key. A long question has no such key, so the app asks it again at each check.

## Rows

`rows` gives only the rows that a window shows, with the totals over all that pass the filters. The question names the filters and the sort, and not a view. So a screen can ask at once, before the change of the view is saved.

Some values move on when nobody changes anything, such as the next day of a series. `holds_until` is the earliest of these times over all pages of the question, not only those in the window. Ask again then.

## What other parts hand in

- **A given field**, such as "last contact". It gives a value for each page, and until when it holds. The notebook shows, sorts and filters it like any other. An empty value can also hold only until a time.
- **Linked dates**, for the kind `event`. A `linked_date` field shows the date of the thing in the field that it follows. The notebook stores none of these dates. It picks the next one, or the last one if all are over.
- **`days_changed`**, which hears in the same write that a date with "Remind me on the day" changed. The other part then asks `marked_days`. The notebook sends no reminder.

_Last verified: 2027-01-02._
