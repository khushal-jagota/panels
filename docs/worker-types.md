# Worker types

A Worker type is a way of paying attention. Coding, research, debugging, and designing a flow do not want the same stages or the same moments of human judgment. A type supplies a reusable preset. Each new Ticket owns the stages it copies from that preset. Custom work can define its own stages without a new type.

## What a type declares

- **The ladder.** Every new or revised preset must put the Brief Stage and its result first. Done comes last. The type defines the stages between them, in any order. In the shipped types the last of these is Consequences, which covers the merge, follow-up Tickets, records and a report. Panels treats it like each other stage. Deployment stays a separate User action.
- **Stage ownership.** A Worker stage (`worker`) is the Worker's to draft. On a **Paired** stage (`user`), the Worker opens the discussion once. The User and Worker continue in the same conversation until they share enough context for a proposal. A **command** stage is one shell command that Regular Staff runs on the Ticket's machine, and its output is the proposal. It declares the command text, a time limit, the names of any saved keys it uses, and whether an interrupted run can start again by itself. The text calls a repository script or a ready command, because nobody can change it once the Ticket exists. See [Worker steps](worker-steps.md#command-stages). Ownership does not decide whether a proposal waits. The [Reviewer choice](tickets.md) does.
- **A specialist skill**, the instructions this kind of Worker reads on top of the shared Worker skill. See [Skills](skills.md).
- **Launch defaults**: the backend, model, and reasoning a new Ticket copies as its starting setup. Shipped types use the tool’s model and effort defaults. The User can save a specific choice in Settings. A change affects future Tickets only.

## The shipped types

Paired stages are marked with `*`.

| Type | For | Stages between Brief and Consequences |
| --- | --- | --- |
| Coding | Product and repository work | What Changes, Implementation |
| Debugging | Finding a cause and defining a fix, without implementing it | Problem Understanding, Root Cause, Proposed Fix |
| Research | A framed question and a sourced synthesis | Research Plan, Findings |
| Exploration | An unclear question worked through with the person | Understanding\*, Research Plan, Findings, Answer\*, Proposed Follow-up |
| Product design | Flows and interactive artifacts before a coding handoff | Wireframe, Design |
| Initiative planning | Turning a confirmed direction into a set of Tickets | Rough Split into Parts, Question Tree, Question Answers\*, Proposed Workers |
| Initiative review | Reviewing a delivered initiative and agreeing follow-up | Review, Feedback\*, Follow-ups |
| New Worker type | Designing and landing another Worker type | Purpose and Boundaries\*, Stages, What Good Looks Like at Each Stage, Model and Effort\*, Drafting |

The Paired stages are where the person's view is the product. Exploration does not race ahead of a shared picture, and does not declare its answer alone. Planning settles open questions with the User before Tickets are proposed. On types with no Paired stage, a person stays involved through stage reviews, for example at What Changes.

A few retired types remain readable on old Tickets. They cannot be used for new work. Automatic report settlement does not grant permission for their human-owned work.

## Changing a type

The database rows are the registry. A new Panels has no types, and a restart does not bring the shipped ones back. Without a type, a Ticket needs its own stages, a backend and a model. A person gets types from a [package](managers.md#packages) or makes them. A home from a release that still brought the shipped types keeps them. Test homes add those with `seed_shipped_worker_types`. The server and the browser both read the rows, and the browser renders whatever ladder it is sent, with no special case per type.

Settings and the command both require the original version for edits. Only a new preset can omit it. This is [the rule for every edit in Settings](design.md). The server checks the workflow and launch defaults separately. A model change and a stage edit both survive in either order. If two editors change the workflow, the server refuses the second save, even if they edited different stages. A refusal leaves the entire preset and its generated guidance unchanged.

On the page of a Worker type in Settings, each change saves by itself. The page sends one save at a time, on the record that the last answer returned, so quick changes do not conflict with each other. After a refusal, the page reads the stored record and compares only the part that the person edited:

- If that part did not change there, the edit goes on the new record, and the person sees nothing.
- If the same text changed there, the typed text stays, with **Show saved** and **Save mine**. Only Save mine replaces the newer text.
- If a choice changed there, the page shows the stored choice and says so.
- If the stage was removed there, the typed text stays on the page until the person removes it.

Text that did not save stays until the app reloads, also when the person leaves the page. When the window closes, the page sends the last edits in one request that can outlive it. A request that is too large for that is not lost without a word: the browser asks before it closes. A save with no clear answer can be stored, so the page reads the stored record before it sends again.

A type cannot take the name of a skill that already exists. Panels refuses the save and changes nothing. This protects the skills of other types, shared skills, and leftover skills. A skill is left over when its type is deleted or moves to a new skill name. To use the name of a leftover skill, delete that skill first, even if the type had that name before.

A new skill name can have lowercase letters a to z, digits, hyphens and underscores. It starts with a letter or a digit. An edit that keeps the type's own skill name works, even if the name is older than this rule.

A preset edit changes future Tickets. Existing Tickets keep their stages, fields, ownership, approvals, guidance, and current position. Their Workers follow the Ticket's own guide, not the type's current skill.

Removing a type stops new Tickets of it. Existing Tickets keep running on their own copy, and its specialist skill stays until explicitly deleted. Tickets use their saved guide even after that skill is deleted. A type with an unfinished Ticket that saved no model cannot be removed, because that Ticket launches from the type's defaults.

Each stage can have instructions for the Worker and review questions for a Manager or The Boss. The same editor and rules apply to both. The Worker’s guide and specialist skill include only the instructions. A creator can add questions after the preset’s questions for one Ticket. Its skill and launch defaults stay intact.

A saved stage can also hold the structure of its proposal and the design of its card. The Worker reads the structure with its workflow guide and at the start of the stage. A custom workflow for one Ticket can set both, and so can a saved Worker type. Regular Staff keeps the HTML of a design while a Ticket, a schedule or a Worker type uses it. A change reaches new Tickets only.

An author works with commands, so a new card needs no release:

1. `panels structure schema` prints how to write both.
2. `panels structure preview` checks the file, draws the card on web and on a phone, and prints the text that the Worker will read.
3. `panels structure save` puts the file on one stage of a saved Worker type. A file without a design removes the design that the stage had, and the answer says so.

On the Worker type page, each stage shows this card in its part "Proposal". It is the card that Review shows, with the words of the last approved result of that stage. A part that this result cannot fill shows the sample of `panels structure preview`. A person presses a part for its settings, drags it to another place, or adds a new one from the row of shapes. A card with its own HTML has no shapes, and only The Boss or a command can change it. Each change goes into the same line of saves as the rest of the page. It holds only what changed: some fields of one part, a new part, a removal or the order. So Undo takes back that one change and leaves a later change by somebody else.

The Worker type page has a field for The Boss at each stage. A message from it goes to The Boss as a normal message of the User, with one more line: the stage and the message ID. The message is the User's yes to that one change, so The Boss does not ask again. `panels structure show MESSAGE_ID --out DIR` writes the parts and the card of that stage to files. `panels structure answer MESSAGE_ID --input-json DIR/shape.json` saves the change and the answer together. Without a file, it only answers. Each message takes one answer, for that stage only. The server refuses the answer if the stage changed after The Boss read it. The page shows the answer, and Undo, until the User closes it.

A Manager can save a whole Worker type, not only the parts and the card of a stage: also its stages, instructions, models and the skill that comes from them. The Manager must first get the User's yes to the exact change. The server does not check that yes. Only the User and The Boss can delete a Worker type.

`panels worker-type show NAME --out DIR` writes a complete copy: the record, and one HTML file for each design. `panels worker-type save` takes that copy, also in another Regular Staff. It refuses a record whose HTML file is missing.

A [package](managers.md#packages) carries types to another home and saves them through this same path. It carries proposal parts and built-in layouts. A package allows 20 parts per stage and 20 per items part, 20 layout entries and 20 references, and 64 characters per part ID. Labels, choices, column names, units and fold titles each fit on one plain line of up to 120 characters. Part IDs in any Worker type cannot use names from `Object.prototype`. It refuses command stages and custom HTML cards. To use the standard card, remove the HTML design in the package copy and keep the parts. Tell the User which stage changed. To copy a whole type privately, use `worker-type show --out` and `worker-type save`. The official Coding package has Coder, Debugger, Designer, Explorer, Planner and Initiative reviewer. They are separate from the shipped types and have their own names. The New Worker type is how new types are made. Changes to an existing type go to the Chief or to a Manager. A Worker drafts the definition. At the final review, the owner can save the record directly. Before the Chief creates or changes a [specialist skill](skills.md), the owner must explicitly approve the exact change in chat. The Worker verifies the live result before that review ends. Consequences then finishes repository follow-through and records the result.

## Decisions that shape it

- **The Ticket owns its stages.** A preset records where the initial workflow came from. It does not control an existing Ticket.
- **Stage work and proposal review are separate.** A Paired stage still needs the User when its proposal passes automatically.
- **Defaults are copied, not referenced.** A Ticket owns its launch setup from creation, so changing a type's defaults never changes running work.
- **Creation has two routes.** Select and adapt a preset, or define stages, ownership, results, and instructions directly. Review the whole workflow before creation.
- **Adding a type is a product decision, not a code change**: a new ladder and a specialist skill, saved as a new definition.

## Code

- `server/worker_types/`: workflow definitions, preset registry, guidance assembly, and storage.
- `server/worker_types/shipped_worker_types.json`: the seed, read by `server/worker_types/shipped.ts`.
- `web/src/components/settings/WorkerSettings.svelte`: Settings → Workers, the types and their defaults.
- `web/src/components/settings/workerType/`: the page of one type, its path of stages and the open stage. `web/src/lib/settings/workflowSaves.svelte.ts` holds its line of saves.
- `web/src/components/settings/workerType/proposal/`: the card of a stage as a person changes it, with the shapes and the message to The Boss. `web/src/lib/settings/proposalEdits.ts` holds the changes, and `server/proposal_editor/` the messages and the example.

_Last verified: 2026-12-22._
