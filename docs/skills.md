# Skills

A skill is the standing instruction for a kind of agent: the shared Worker skill, a specialist skill for each Worker type, the Manager skill, the Chief skill and an orientation to Regular Staff. Every backend gets the same words.

## Personal skills

Setup and Settings → Skills and connections ask the machines for names, descriptions and file lists. The machine looks only under `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. It counts a linked folder only once and stays inside the home. It skips hidden entries, `synced` folders, internal links and copies that Regular Staff installed. Visible files such as `config.json` and `tokens.json` go through the same key check as every other file.

A preview shows the instructions and file list. Copy or Bring checks that they still match, reads the supporting files and refuses known key formats. The home keeps one copy in `personal_skills`. A separate index holds file names and a digest that covers instructions, file bytes and executable permissions. Listing saved skills reads the index. Opening a row reads its instructions. Edits and removal affect this copy only. The original does not track it.

In Settings, **Add a skill** also accepts a chosen or dropped SKILL.md, .zip or .skill, a GitHub repository, folder or SKILL.md link, or instructions written here. The home streams a GitHub collection to a temporary archive and removes the archive after preview. It keeps the reviewed files in memory while the preview is open. The browser receives the instructions and file names. If the home restarts, open the preview again. Public repositories work without an account. For a private repository, the GitHub connection requests a temporary download link. The preview names each refused skill and gives the reason. It shows the text, included files and skipped paths of each chosen skill. Scripts travel with their executable bits and do not run during import. Add saves the reviewed copies together. A replacement needs the saved version that the person saw.

At each start the home checks the standard skills first. If a standard skill has the same name, even with different capitalization, agents get the standard skill. Settings marks the personal copy and keeps it available for reading, editing and removal. A damaged copy stays removable. The home skips it and continues with the other skills.

Each updated machine checks the version on connection and at each start. The start message holds one version ID. A machine downloads only missing versions in parts, checks their contents and publishes complete skills. A broken connection leaves the previous copies in place. The machine resumes the transfer on reconnection. Even a queued start checks for a newer version. While the machine retries a transfer, the Worker shows **Waiting for skills**. If the computer cannot install one skill, Settings names it and gives the reason. If the home still has the same version but sends an error or files that fail verification three times, the machine also skips that skill and gives the reason. A lost connection does not count as a failed file. Agents start with the other skills. Each account updates independently. Removal and replacement clear obsolete downloads, links and copies when the machine synchronizes.

The home prepares imports and setup copies on a background thread. A separate reader serves the current download for each machine, so two machines can fetch different skills without reloading each file for each part. A repeat start reads only the index.

Older machines still receive the copies that fit in their start message. Settings names any skills left out of the last start and asks for a machine update.

The runtime must fit one skill in a text value. With base64 encoding this allows about 384 MiB of files, less the instructions and file names. A skill that cannot fit shows the reason in its row.

A matching local folder stays in place. On the source machine, Codex disables the original shared path for the run while the machine uses the copy. A second computer with its own shared copy can still show both.

## Regular Staff skills

A new agent gets its standing instructions as [starting files](starting-files.md) if its set holds any. The role skills below serve the agents without them.

- Skill rows in the database. Structured preset guidance generates the specialist skill rows.
- Published copies. Regular Staff writes each row to a skill folder, and machine code puts links to its own copies in the account folder of each agent. fx follows no links, so it gets real copies.
- A seed packaged with the code. It fills only a new database, so an edit there reaches no running agent.
- Supporting files beside `SKILL.md`. They live only on disk. The skills backup copies them.

Settings and `staff skill` edit skills. If the text changed after the editor opened it, the server refuses the save from Settings, and the page keeps the typed text ([the rule for every edit](design.md)). The description and the instructions are checked separately, so a change to one does not block the other. `staff skill` and `staff worker-type skill` replace what is saved. A saved skill reaches an agent the next time it loads the skill. A Worker follows the workflow guide that it received at kickoff, so a later change to a specialist skill does not reach an older Ticket. See [Worker types](worker-types.md).

## Approval

A skill changes only when the owner approves the exact text (see [the decisions](invariants.md)). This also covers batches, deletions, supporting files and changes to specialist skills through Worker presets. The Chief, or a Manager that saves a Worker type, must show the owner the exact proposal in chat and wait for explicit approval. If any part changes, the agent must ask again. The owner can give the Chief a lasting permission to change skills without this approval. The server does not check chat approval.

## Code

- `server/skills/`: rows, published copies, saved history (`data.ts`) and the check behind `staff skill check` (`staleness.ts`).
- `server/skills/seeds/`: the seed.
- `server/worker_settings/`: the HTTP routes.
- `web/src/components/settings/SettingsSkillSections.svelte`: the editor.
