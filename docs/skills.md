# Skills

A skill is the standing instruction for a kind of agent: the shared Worker skill, a specialist skill for each Worker type, the Manager skill, the Chief skill and an orientation to Regular Staff. Every backend gets the same words.

## What it is made of

- Skill rows in the database. Structured preset guidance generates the specialist skill rows.
- Published copies. Regular Staff writes each row to a skill folder, and machine code puts links to its own copies in the account folder of each agent. fx follows no links, so it gets real copies.
- A seed packaged with the code. It fills only a new database, so an edit there reaches no running agent.
- Supporting files beside `SKILL.md`. They live only on disk. The skills backup copies them.

Settings and `panels skill` edit skills. If the text changed after the editor opened it, the server refuses the save from Settings, and the page keeps the typed text ([the rule for every edit](design.md)). The description and the instructions are checked separately, so a change to one does not block the other. `panels skill` and `panels worker-type skill` replace what is saved. A saved skill reaches an agent the next time it loads the skill. A Worker follows the workflow guide that it received at kickoff, so a later change to a specialist skill does not reach an older Ticket. See [Worker types](worker-types.md).

## Approval

A skill changes only when the owner approves the exact text (see [the decisions](invariants.md)). This also covers batches, deletions, supporting files and changes to specialist skills through Worker presets. The Chief, or a Manager that saves a Worker type, must show the owner the exact proposal in chat and wait for explicit approval. If any part changes, the agent must ask again. The owner can give the Chief a lasting permission to change skills without this approval. The server does not check chat approval.

## Code

- `server/skills/`: rows, published copies, saved history (`data.ts`) and the check behind `panels skill check` (`staleness.ts`).
- `server/skills/seeds/`: the seed.
- `server/worker_settings/`: the HTTP routes.
- `web/src/components/settings/SettingsSkillSections.svelte`: the editor.
