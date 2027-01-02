# Pages and lists

The notebook holds pages, labels and lists. Each row of a list is a page, so one page can stand in many lists without a copy. A person or a company is a page with a label. No label and no list is special in the code.

No screen uses the notebook yet, and no other part hands something in.

- [`server/shared/notebook.ts`](../server/shared/notebook.ts): all that the home and the screens both use. What stands in the notebook, each change, each question and its answer.
- [`server/notebook/index.ts`](../server/notebook/index.ts): the one door for other parts of the home. What they call, and what they hand in.
- [`server/shared/field_types.ts`](../server/shared/field_types.ts): how each type of field reads a value. A screen uses it too, so a typed value looks right before the home answers.

Inside `server/notebook/`, `writer.ts` takes each change, and `changes/` has one file for each kind of thing. `reads.ts`, `lists.ts` and `rows.ts` answer the questions, and `bring_in.ts` takes a CSV file. `handed_in.ts` asks the other parts. `logic/` knows no database. Only `data/` has SQL.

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

- **The tree leaves out a page at the top that has a label or stands in a list, if no pages stand in it.** There can be very many of them, and the tree never reads them. So it takes the same time with 100,000 pages in lists as with none.
- **A label can be deleted,** also the first two. Its pages keep the id and show no label. When the label comes back, they have it again, except a page that got another one since.
- `FIRST_LABELS` and `FIRST_FACTS` are the ids of the rows that each home starts with. They stay the same after a new name. A part that makes a page with one of them asks first if the label is there.
- After two pages became one, a read with the old id gives the one that stays. Its inner pages stand in that one. Each page keeps its own values, and the part that joins two pages moves them.
- **If a page becomes one with a page deep inside it,** the one that stays stands at the top, and the pages that were between them stand in it.
- A label is a setting, so it has no address and is not in `THING_KINDS`. The list of all pages with a label is a view of the screen, which builds its own path.

## Values

- **A value stays as it was written.** `value` is what stands there, and `means` is how the type of the field reads it. A screen shows `means` and gives `value` back as `saw`. `does_not_fit` shows the old words.
- **A new type of a field changes no value.** So its undo is exact. If the new type is `choice`, the home makes the choices from the words that stand there.
- **There is one type for links,** and it takes any thing. If it is narrowed to a list, that list gets a field `link_back` with the same links. They are stored once. The home makes this field and takes it away with the narrowing. Nobody else can.
- **If the type becomes `link`, words that name exactly one page become a link to it.** All other words stay and show as words that do not fit. Undo brings all words back.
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

## Lists and views

- **A list and a label both have rows.** The rows of a label are all pages with it, oldest first, and nobody can put them in another order. Each has columns and views of its own, and a new label starts with its facts as columns.
- **A page that leaves a list keeps its values for it.** They come back with the page.
- **A list whose new pages get a deleted label gives none** until that label comes back.
- **A copy of a list** takes its fields, rows, values and views. A field that is narrowed to a list is open in the copy, because the other list shows only the links of the first one.
- **A view keeps its filters and its sort when a field goes or changes its type.** One that does not fit the field does not count, and it counts again after an undo.
- **A page or a list leads to all that stands in its fields of the type `link`.** Things keeps these links and finds the way back.

## Rows

`rows` gives only the rows that a window shows, with the totals over all that pass the filters. The question names the filters and the sort, and not a view. So a screen can ask at once, before the change of the view is saved.

- **Empty rows stand last in both directions,** and values that do not fit stand before them.
- **A date with "Every year" has no year here.** Filters, the sort and the calendar use the month and the day. A filter from December to January goes over the end of the year. 29 February stands on the 28th in the other years.
- **Links sort by the live names of the things,** which each kind says. If a thing of another part gets a new name, an open window hears of it at the next change of the notebook.
- **The home reads all pages of the list for each question,** in a reader thread. That takes about 60 ms for 10,000 pages and 0.5 to 2 seconds for 100,000, on a busy server.

Some values move on when nobody changes anything, such as the next day of a series. `holds_until` is the earliest of these times over all pages of the list, for its columns and for each field that the question names. So it counts a page that does not show or does not pass. Ask again then.

## CSV

- **`table` gives all rows of a question** with the columns of the list. A link stands there with its name.
- **`bring-in` puts a file into a list that exists.** The first cell of a row is the name of the page. A page that has this name already comes into the list, and no second one is made.
- **A value that stands in a page stays.** The file fills only what is empty.
- A column goes into the field with its name. For a new one, the home guesses the type. Words stay as they stand in the file, also if they do not fit.
- **The whole file is one act, with one undo,** in writes of 50 rows, so that no other work waits long. The ids come from the act, so the same call again writes nothing twice.

## What other parts hand in

[`server/notebook_parts.ts`](../server/notebook_parts.ts) is the one place for it. The notebook asks these parts also in a reader thread, so they only read the database.

- **A given field**, such as "last contact". It gives a value for each page, and until when it holds. The notebook shows, sorts and filters it like any other. An empty value can also hold only until a time. It is a fact, so each list can show it and a label can start with it. Nobody can change its name or type.
- **Linked dates**, for the kind `event`. A field of the type `linked_date` shows the date of the thing in the field that it follows. That field must be a fact or belong to the same list. The notebook stores none of these dates. It picks the next one, or the last one if all are over.
- **`revision`** of each part moves when one of its values changes. So an open list that reads this part asks again.
- **`days_changed`**, which hears in the same write that a date with "Remind me on the day" changed, or its mark, or that a page left the list or came back. The other part then asks `marked_days` for these pages. The notebook sends no reminder.

`notebook.read` leaves out what other parts give, because such a part can call it itself. A window and an agent get it.

A moment stands on its day in the `time_zone` of the question. A whole day comes before the moments on it.

With 10,000 pages, a sort by the date of a linked event takes about 80 ms on a busy server, and about 1.2 seconds with 100,000. That has the search for `holds_until` in it. A list that only shows such a column takes almost as long, because that search reads all its pages.

_Last verified: 2027-01-02._
