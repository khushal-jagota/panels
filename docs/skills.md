# Skills

A skill is the standing instruction for a kind of agent: the shared Worker skill, a specialist skill for each Worker type, the Manager skill, the Chief skill and an orientation to Regular Staff. Every backend gets the same words.

## Personal skills

Setup and Settings → Skills and connections ask the machines for names, descriptions and file lists. The machine looks only under `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. It counts a linked folder only once and stays inside the home. It skips hidden entries, settings, logins, MCP files, synced folders, internal links and copies that Regular Staff installed.

A preview shows the instructions and file list. Copy or Bring checks that they still match, reads the supporting files and refuses known key formats. A skill can contain up to 512 KiB. The home keeps the copy in `personal_skills`. Edits and removal affect this copy only. The original does not track it.

Machines that support personal skills receive their files and executable bits with the next start. A matching local folder stays in place. On the source machine, Codex disables the original shared path for the run while the home has the copy. A second computer with its own shared copy can still show both.

## Regular Staff skills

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
