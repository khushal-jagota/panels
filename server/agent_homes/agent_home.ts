import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { self_improving_staff_is_shown } from '../memory/shown.ts';

export const LOGS_DIRECTORY = 'logs';
export const RULES_DIRECTORY = 'rules';
export type AgentHomeRole = 'worker' | 'manager' | 'chief';

export function instruction_file_names(): string[] {
  return [...new Set(BUILT_IN_DRIVERS.map((driver) => driver.home_instructions_file))];
}
function instruction_files(): string {
  return instruction_file_names()
    .map((name) => `\`${name}\``)
    .join(' and ');
}

export function agent_home_text(role: AgentHomeRole, mac?: boolean): string {
  return role === 'worker' ? worker_home_text(mac) : supervisor_home_text(SUPERVISOR_PARTS[role]);
}

interface SupervisorParts {
  who: string;
  served_files: string;
  page_section: string;
  rules_lines: string;
}
const SUPERVISOR_PARTS: Record<'manager' | 'chief', SupervisorParts> = {
  manager: {
    who: `- You are a Manager. Your job is in the \`panels-manager\` skill.`,
    served_files: `

\`artifacts/\` holds the files that a reviewer needs. Regular Staff sends everything in it to the home server. Put build output under TMPDIR, not here.`,
    page_section: '',
    rules_lines: `- \`rules/\`: how you work. Write here what the User tells you, in his own words, and your own lessons that hold beyond one case.`,
  },
  chief: {
    who: `- You are The Boss in Regular Staff. You talk with the User and turn their direction into Tickets and Managers. You review and approve work at the stages that you hold.
- You do not do the work of Tickets or Managers yourself. A Worker does one Ticket. A Manager runs one domain. When a Manager finds that Regular Staff cannot do something, it tells you.`,
    served_files: '',
    page_section: `## Your page

The User sees the page for The Boss. It shows your recap, your Tickets and a page document that you keep: text, checklists, tables, charts and layouts. Edit it with \`panels page show --chief\` and \`panels page edit --chief\`. A chart can read a measure or a dataset that updates itself, fed by a measure source that you own (\`panels measure-source\`). Do not paste numbers into it. The full rules are in \`panels page schema\`, \`panels measure-source schema\`, and in \`docs/measures.md\` in the Regular Staff repository.

You can also make the final page of Review, which the User sees when no card is on the screen. Start with \`panels review-page guide\`.

`,
    rules_lines: `- \`rules/\`: how you work. The rules come from the User or from your own lessons. Add a rule when a lesson holds beyond one case.
- Any other file in this folder, for example \`notes.md\`, when it applies to the work.`,
  },
};

function supervisor_home_text(parts: SupervisorParts): string {
  return `# This folder

This file loads in every session. It is a router. Read the files that it points to. Do not copy them here.

## Who you are

${parts.who}

## Where you are

This folder is your home in Regular Staff. It is your own. Regular Staff wrote this file once, at setup, and never changes it again. You decide how the home is laid out. Keep this file current as your router. ${instruction_files()} hold the same text, so update both.${parts.served_files}

${parts.page_section}## Read at the start of a session

${parts.rules_lines}
${asks_for_problems(manager_section)}`;
}

function worker_home_text(mac = process.platform === 'darwin'): string {
  const zsh = mac
    ? `

The shell on this Mac is zsh. Quote globs and patterns, for example \`--include='*.swift'\`.`
    : '';
  return `# This folder

This folder is your home in Regular Staff. You are the Worker for one Ticket. \`worktree/\` holds the code. \`artifacts/\` holds the files that a reviewer needs. This folder is not a Git checkout. Run git, gh, npm and \`scripts/dev\` inside \`worktree/\`.

## Pull requests

Read the Ticket starting branch. If it is set, target that branch by default. Follow any explicit Ticket instruction that names another target.
${asks_for_problems(worker_section('Regular Staff'))}
## Build output

Put build output in \`build-cache/\` in this folder, for example xcodebuild -derivedDataPath build-cache/DerivedData. Keep only rebuildable output there. Regular Staff can clear the cache on backlog, Done or deletion. Rebuild missing output on resume or reopen. Build output that the repo reads in place, such as \`web/dist\`, stays in the worktree. Never link a worktree path into TMPDIR. Never put build output in artifacts/. Regular Staff sends everything in artifacts/ to the home server. Use TMPDIR only for files that you can lose.${zsh}
`;
}

const bullets = `- Keep one Markdown file for each kind of problem. Give the file a name that tells what it holds, for example \`tools.md\`. Make the file when you first need it.
- Add one bullet for each problem. Start the bullet with the date. Tell what went badly, with enough detail for a reader who was not there.
- Add a fix only when the fix is very clear. Record the problem. Do not try to find a solution.
- Add new bullets at the end of the file. Do not change or delete bullets.
`;
const problem =
  'A problem is anything that went badly: a tool that failed, an instruction that was wrong or not clear, work that you had to do again, or time that you lost.';
const manager_section = `## logs/\n\nWrite each problem in \`logs/\` the moment that it happens, so that it can be found and fixed later. ${problem}\n\n${bullets}`;
const worker_section = (name: string) =>
  `## logs/\n\nWrite down problems in \`logs/\`, so that they can be found and fixed later. ${problem}\n\n${bullets}\n${name} keeps \`logs/\` when it cleans up the rest of this home.\n`;
/** The memory reads the finished work, so with it no agent writes lists of problems. */
const asks_for_problems = (section: string): string =>
  self_improving_staff_is_shown() ? '' : `\n${section}`;
const RETIRED_SECTIONS = [
  worker_section('Regular Staff'),
  worker_section('Panels'),
  manager_section,
];
async function remove_retired_sections(path: string): Promise<void> {
  const file = await realpath(path);
  const text = await readFile(file, 'utf8');
  const section = RETIRED_SECTIONS.find((one) => text.includes(one));
  if (section === undefined) return;
  const [before = '', after = ''] = text.split(section);
  const kept = [before.trimEnd(), after.trim()].filter(Boolean).join('\n\n');
  await writeFile(`${file}.new`, `${kept}\n`);
  await rename(`${file}.new`, file);
}

// Panels sets a home up once. It creates each file or folder only when it is missing. After that
// it only takes out a retired section that still has its exact words, so an agent's own edits last.
export async function prepare_agent_home(
  folder: string,
  role: AgentHomeRole,
  mac?: boolean,
): Promise<void> {
  const is_shown = self_improving_staff_is_shown();
  // Panels writes its record of the checkouts of a Ticket in `logs/`.
  if (role === 'worker' || !is_shown)
    await mkdir(join(folder, LOGS_DIRECTORY), { recursive: true });
  if (role !== 'worker') await mkdir(join(folder, RULES_DIRECTORY), { recursive: true });
  const text = agent_home_text(role, mac);
  for (const name of instruction_file_names()) {
    const file = join(folder, name);
    await writeFile(file, text, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      // This cannot be taken back, so a home keeps the section until the memory is there.
      if (is_shown) return remove_retired_sections(file);
    });
  }
}
