# Things and their changes

A thing is something that a link can open: an event, a Ticket, and later a page, a list or a file. `server/things/` holds what is the same for each kind of thing. A part, such as the calendar, says once what its kind is and how it writes a change. Each change then goes through one function, and history, undo and the sending to an outside service come with it.

**Only the form stands so far.** `server/things/contracts.ts` has the types, and no function takes a change yet. Nothing in the app uses it.

## What a part hands in

- A **kind** says what a thing is: its name, one line about each thing, and who can see it.
- A **writer** says how a change is made. `check` changes nothing and can take its time. `write` is short and runs inside an open database write. It gives back the lines for the record, and it never writes them itself. One kind of thing can have several writers.
- If changes go to an outside service, the writer also gives `send` and `is_it_there`.

If a part cannot do something, it says no and why. A new line of a kind or a writer comes together with the code that reads it. So links, search, the bin and the commands for agents add theirs later.

## A change

A change names its writer, what it is about, what the author **saw** there and what they **want** there. Nothing there is null. So "make" saw null, and "delete" wants null. The writer compares `saw` with what stands there, and never writes over a newer value.

A line of the record has the same two values as `before` and `after`. To undo is a change that saw `after` and wants `before`, so the same two functions of the writer do it.

Changes that belong together are one **act**, with one random id. Each change has a number in its act, so a call that comes twice counts once. Changes with the same `together` go in and back only as a group.

A change names a person by id, and never "the owner". [Who may act](authority.md#who-did-it) says where that comes from.

## Addresses

`server/shared/thing_address.ts` has the one list of kinds. `address_of` makes an address and `read_address` reads one, at home and on the screens. Nobody writes an address by hand. A form of an address can be added and never goes away, because links stand in texts for years.

## Code

- `server/things/index.ts`: the one door. `server/tools/native_style.ts` refuses a new import of another file of the folder.
- `server/shared/thing_address.ts`: kinds and addresses.

_Last verified: 2027-01-02._

## People ties

People supplies the `people.ties` writer. Each tie has a stable ID. A return to a company gets a new ID. `tie_change` puts that ID in the field of both pages, so two periods in one act stay separate. To add a person and a job, first save the page. Use its ID in a second call with the same act and the next change number. Omit `more_comes` on both calls. A refusal leaves the page in place.

Inside People, `ties_of` takes a viewer and either page. It returns the tie, the label for that side and the input for Placing. Messages travel from the first page to the second for jobs and deal roles. A custom kind supplies both labels and its own message setting. Placing uses the full history, including jobs with no known start. Both supplied dates count as whole local days.

The writer checks the previous value again during the write, including for Undo. A group succeeds or stops together. Restore leaves jobs alone. Things owns the change record and chooses the act to undo.

Inside People, `tie_kinds(sql, viewer)` lists the built-in and custom kinds available to the viewer. A tie stores the kind ID. A custom kind has one record for both labels and the message setting. Pass that record through `tie_change` to create, edit or remove it. Its change line names the kind, so Undo applies once for all ties that use it. Remove or reassign those ties before deleting the kind.
