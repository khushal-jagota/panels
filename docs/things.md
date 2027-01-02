# Things and their changes

A thing is something that a link can open: an event, a Ticket, and later a page, a list or a file. `server/things/` holds what is the same for each kind of thing. A part, such as the calendar, says once what its kind is and how it writes a change. Each change then goes through one function, and history, undo and the sending to an outside service come with it.

**Not built yet:** undo, Restore, the row of changes that wait to go out, and the permission card. A change that uses an account, or a line with `goes_out`, gives an error until then. Nothing in the app uses Things yet.

## What a part calls

`server/areas.ts` makes one `Things` for the home from all kinds and writers. Each area gets it as `things`.

| Call                              | What it does                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `change(act, changes)`            | The way in for a screen or an agent. It asks `check` of each writer, then writes.                                                       |
| `apply(tx, act, changes)`         | The last step alone, inside a write that is open already. If the caller then throws, the changes, their lines and their answers all go. |
| `describe(sql, viewer, things)`   | The name and one line of each thing. A thing that this viewer cannot see is `gone`.                                                     |
| `history(sql, viewer, thing, …)`  | The lines about a thing, the newest first, with who, when and which act.                                                                |
| `known(sql, kind, outside_ids)`   | Our ids for the ids of a service.                                                                                                       |
| `hand_over_ids(tx, things)`       | For a part that made ids before it used Things.                                                                                         |
| `forget(tx, things)`              | Takes the words of a thing out of the record for good. Who, when and which thing stay.                                                  |
| `becomes_one(number, old, stays)` | Makes the change that turns two things into one.                                                                                        |

## What a part hands in

- A **kind** says what a thing is: its name, one line about each thing, and who can see it.
- A **setting** can be a kind too, such as a label or a field of a list. It has no address, so it is not in `THING_KINDS`, and its part hands in the same kind and writer as for any thing.
- A **writer** says how a change is made. `check` changes nothing and can take its time. `write` is short and runs inside an open database write. It gives back the lines for the record, and it never writes them itself. One kind of thing can have several writers.
- If changes go to an outside service, the writer also gives `send` and `is_it_there`.

If a part cannot do something, it says no and why. A new line of a kind or a writer comes together with the code that reads it. So links, search, the bin and the commands for agents add theirs later.

## A change

A change names its writer, what it is about, what the author **saw** there and what they **want** there. Nothing there is null. So "make" saw null, and "delete" wants null. The writer compares `saw` with what stands there, and never writes over a newer value.

A change can also name a **part** of a thing, as an address can: one day of a repeating event by its original start. Null is the whole thing.

A line of the record has the same two values as `before` and `after`. To undo is a change that saw `after` and wants `before`, so the same two functions of the writer do it.

The id in `about` is null if the writer makes the id of a new thing. A screen can also make the random id itself, and then `saw` is null. Things does not judge an id. The writer takes a new one of the right form and refuses one that exists.

### What goes in

- If a writer asks a question (`choose`), or a writer of our own data refuses, nothing of the call goes in. The other changes say so.
- A change that somebody else changed since (`changed_since`), or that `stays`, stops alone. So does a change that an outside service refuses.
- Changes with the same `together` go in and back only as a group. If one stops, the writer stops all of them. Things gives an error if it stops only a part, and keeps the name of the group on each line of the record.
- `together` holds for one writer. If changes of two writers must go in together, the caller opens one write, calls `apply` for each and throws if one stops.

### An act

Changes that belong together are one **act**, with one random id. Each change has a number in its act.

- **A call that comes twice gets its first answer**, with the ids of the things. So a caller that stopped between two calls can go on, and no second person appears. Things looks only at the act and the number. Only a saved change has a saved answer. A change that stopped is tried again.
- **An act that makes a thing and then needs its id takes two calls**, such as a new person and then the tie to their company. The first answer gives the id, and the second call has the next numbers. The person can go in while the tie is refused, and the answer says so. Inside an open write, the two calls are two `apply`, and an error takes back both.
- An act is finished after each call without `more_comes`. A later call can still join it. A call of another author cannot.

### Who allows a change that goes out

The waiting row and its part in Connections are not built yet. This is the rule that a writer builds on.

- `check` says which accounts and tools a change uses (`uses`), and no writer knows the permissions. Things asks Connections.
- The change of a person on a screen needs no card. They said yes to exactly this, and the permissions are for agents. So `who` comes from `identity` of the request, never from its body.
- The change of an agent follows the permissions, with the card in its chat. An undo counts who takes back.
- The row keeps who allowed each entry: the person, the card, or the permissions at that moment. When the entry goes out, Connections gives a permit for this entry, its accounts and its tools. The entry of an agent does not go out if the tool is Off by then. Only the row can ask for this.
- If the home sends something later by itself, its author names the change that it `follows`, such as the "Out of office" that declines each invitation. That change says who allowed it, and the entry can use only the accounts and tools that it named. After that change was taken back, a new entry is refused and a waiting one is stopped.
- `send` and `is_it_there` get the permit and hand it to Connections with each call.
- A change that goes out takes `change` and not `apply`, because only `check` says what it uses.

### The record

One act has one line for each place that it changed. Two lines of one writer become one only if kind, id, part and field are the same for each thing. So two days of a repeating event stay two lines, and each goes back to its own value. Only the writer reads the name of a field, so any name is right.

`cannot_go_back` on a line that goes out counts only after it went out. Until its sending starts, a person can stop it. Each part waits and fails for itself, and its entries go out in the order of the thing. A change of the whole thing also counts for each of its parts. The time before the sending is counted once: an entry that then waits for the internet or the Mac gets no new time.

A change names a person by id, and never "the owner". [Who may act](authority.md#who-did-it) says where that comes from.

## Ids

An outside id is kept only as a fingerprint, because it can hold a mail address. One thing can have several.

If two things become one, the old id leads to the one that stays, and no row is written again. So each part keeps the id that it has, and the merge can go back. `describe`, `history` and `known` follow the id. For a question of its own over many rows, a part can join the view `thing_state`. No other table of Things is open to another part.

## Addresses

`server/shared/thing_address.ts` has the one list of kinds. `address_of` makes an address and `read_address` reads one, at home and on the screens. Nobody writes an address by hand. A form of an address can be added and never goes away, because links stand in texts for years.

## Code

- `server/things/index.ts`: the one door. `server/tools/native_style.ts` refuses a new import of another file of the folder, and a question to its tables. The screens take only types, straight from `contracts.ts`, so that file imports little.
- `server/things/things.ts`: the way in and the reads. `record/` has the acts, the answers and the lines. `ids/` has the outside ids and the merges.
- `server/tickets/thing_kind.ts`: a Ticket as a kind. Its changes keep their own way in.
- `server/shared/thing_address.ts`: kinds and addresses.

_Last verified: 2027-01-02._
