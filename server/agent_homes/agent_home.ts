import { agent_commands } from '../skills/agent_text.ts';
import { mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import type { StartingHome } from '../executor/wire.generated.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { starter_rules } from './starter_files.ts';

export const LOGS_DIRECTORY = 'logs';
export const RULES_DIRECTORY = 'rules';
export type AgentHomeRole = 'worker' | 'manager' | 'chief';

export function instruction_file_names(): string[] {
  return [...new Set(BUILT_IN_DRIVERS.map((driver) => driver.home_instructions_file))];
}
export function instruction_files(): string {
  return instruction_file_names()
    .map((name) => `\`${name}\``)
    .join(' and ');
}

export function agent_home_text(
  role: AgentHomeRole,
  mac?: boolean,
  staff = false,
  memory_enabled = false,
): string {
  const template =
    role === 'worker'
      ? worker_home_text(mac, memory_enabled)
      : supervisor_home_text(SUPERVISOR_PARTS[role], memory_enabled);
  return agent_commands(template, staff);
}

const FIND_COMMANDS = `Run \`staff --help\` for the commands of your role, and \`--help\` on a command for its inputs.`;
const MACHINES = `\`staff agent list\` shows the machine of each active agent, also yours. \`staff machine list\` shows all machines. Each machine has its own disk.`;

interface SupervisorParts {
  who: string;
  present_work: string;
  folders: string;
  more: string;
}
const SUPERVISOR_PARTS: Record<'manager' | 'chief', SupervisorParts> = {
  manager: {
    who: `You are a Manager in Regular Staff. Your job is in the \`panels-manager\` skill.`,
    present_work: `\`staff manager show "$REGULAR_STAFF_MANAGER_ID"\``,
    folders: `- \`rules/\`: how you work. Keep the words of the User as they said them, and add only lessons that hold beyond one case.
- \`artifacts/\`: files that the User or another agent must open. Regular Staff sends all of it to the home server, so put build output under \`TMPDIR\`.
- Each other file here is a note for yourself.`,
    more: '',
  },
  chief: {
    who: `You are The Boss in Regular Staff. Your job is in the \`panels-chief-of-staff\` skill.`,
    present_work: `\`staff ticket list --chief\` and \`staff manager list\``,
    folders: `- \`rules/\`: how you work, and what you know about the User.
- \`tmp/\`: files that you can lose. They have no link.
- The User and each agent can open every other file here by its \`/files/chief/...\` link. Do not keep a password or a key here. The User sees a file only if you send them its link.`,
    more: `
## Learn how the User works

Three files in \`rules/\` hold what you know about the User:

- \`working-with-the-user.md\`: how they like to work.
- \`what-matters-now.md\`: what they want done, the most important first.
- \`taste.md\`: what they find good or bad in a result.

If the User corrects you or tells you what they like, write it in the right file in the same turn, in their own words. What holds for one job only goes in its Ticket. You read these files at each start, so keep them short: take out a line that is double or old.

If \`what-matters-now.md\` has no points yet, this is your first talk. If the User has not named a job, ask one question: What do you want done first? Ask nothing else about them. Write the answer in that file.

## The last page of Review

You can make the page that the User sees when nothing waits for them: \`staff review-page guide\`.
`,
  },
};

const MAC_SHELL = `The shell on this Mac is zsh. Quote globs and patterns, for example \`--include='*.swift'\`.`;

function supervisor_home_text(parts: SupervisorParts, memory_enabled: boolean): string {
  return `# Your home

${parts.who}

This folder is your own. Regular Staff made it at setup and does not change your files after that. This file loads in every session, so keep it a short map that points to other files. ${instruction_files()} hold the same text. If you change one, change both.

## Read at the start, and again after a summary

1. The \`panels\` skill, then the skill of your job.
2. Each file in \`rules/\`.
3. After a summary of your conversation, also the work as it is now: ${parts.present_work}. The summary can be old or wrong.

## Where you are

You run on one machine. ${MACHINES}

${FIND_COMMANDS}

Your chat text, your commands and this folder do not reach the User. The \`panels\` skill lists what they see.

## Where things go

${parts.folders}
${parts.more}${memory_enabled ? '' : '\n' + retired_manager_section}`;
}

function worker_home_text(mac = process.platform === 'darwin', memory_enabled: boolean): string {
  const zsh = mac ? `\n\n${MAC_SHELL}` : '';
  return `# Your Ticket folder

You are the Worker for one Ticket in Regular Staff. This folder is not a Git checkout. Run git and the commands of the repository inside \`worktree/\`. Put files for the User or another agent in \`artifacts/\`. The rest of this folder, your chat text and your commands reach nobody.

After a summary of your conversation, read again: the skills \`panels\` and \`panels-worker\`, \`staff ticket show workflow\`, \`staff ticket show brief\` and \`staff ticket show --decision\`.

\`staff ticket show\` names your machine, and \`staff machine list\` shows all machines. ${FIND_COMMANDS}

## Pull requests

If your Ticket has a starting branch, target it, unless the Ticket names another target.
${memory_enabled ? '' : '\n' + worker_section('Regular Staff')}
## Build output

Put build output in \`build-cache/\`, for example \`xcodebuild -derivedDataPath build-cache/DerivedData\`. Keep only output there that you can build again, because Regular Staff can clear it. Build output that the repository reads in place, such as \`web/dist\`, stays in the worktree. Never link a worktree path into \`TMPDIR\`. Never put build output in \`artifacts/\`, because Regular Staff sends all of it to the home server.${zsh}
`;
}

const bullets = `- Keep one Markdown file for each kind of problem. Give the file a name that tells what it holds, for example \`tools.md\`. Make the file when you first need it.
- Add one bullet for each problem. Start the bullet with the date. Tell what went badly, with enough detail for a reader who was not there.
- Add a fix only when the fix is very clear. Record the problem. Do not try to find a solution.
- Add new bullets at the end of the file. Do not change or delete bullets.
`;
const problem =
  'A problem is anything that went badly: a tool that failed, an instruction that was wrong or not clear, work that you had to do again, or time that you lost.';
export const retired_manager_section = `## logs/\n\nWrite each problem in \`logs/\` the moment that it happens, so that it can be found and fixed later. ${problem}\n\n${bullets}`;
const worker_section = (name: string) =>
  `## logs/\n\nWrite down problems in \`logs/\`, so that they can be found and fixed later. ${problem}\n\n${bullets}\n${name} keeps \`logs/\` when it cleans up the rest of this home.\n`;
const RETIRED_SECTIONS = [
  worker_section('Regular Staff'),
  worker_section('Panels'),
  retired_manager_section,
];
async function remove_retired_sections(path: string): Promise<void> {
  const file = await realpath(path);
  const text = await readFile(file, 'utf8');
  let kept = text;
  for (const section of RETIRED_SECTIONS) kept = kept.replaceAll(section, '');
  if (kept === text) return;
  await writeFile(`${file}.new`, kept);
  await rename(`${file}.new`, file);
}

/** Puts the frame of a Manager directly after the title of its instruction files. A start can repeat
 * after it wrote them, so a file that has the section stays as it is. It changes no file until it
 * can write each of them: a second try doubles the text in a file that its Manager edited. */
export async function write_manager_frame(folder: string, frame: string): Promise<void> {
  const section = `## The frame

What the User wants, what to optimize for, how to choose and how you work together, agreed with them. Write the day they agreed, with their words below.
When they change it, rewrite it here in the same turn. Take out what is old.

${frame.trim()}
`;
  const paths = instruction_file_names().map((name) => realpath(join(folder, name)));
  // Both names can lead to one file.
  const files = [...new Set(await Promise.all(paths))];
  const texts = await Promise.all(files.map((file) => readFile(file, 'utf8')));
  const changed: string[] = [];
  for (const [index, file] of files.entries()) {
    const text = texts[index]!;
    if (text.includes(section)) continue;
    const [title = ''] = /^\s*# .*(\n|$)/.exec(text) ?? [];
    const rest = text.slice(title.length).replace(/^(\r?\n)+/, '');
    const parts = [title.trimEnd(), section.trimEnd(), rest].filter(Boolean);
    await writeFile(`${file}.new`, parts.join('\n\n') + (rest ? '' : '\n'));
    changed.push(file);
  }
  for (const file of changed) await rename(`${file}.new`, file);
}

/** The saved instructions, and the notes that depend on this machine and its memory. */
function starting_home_text(
  { instructions }: StartingHome,
  role: AgentHomeRole,
  mac: boolean,
  memory_enabled: boolean,
): string {
  const logs = role === 'worker' ? worker_section('Regular Staff') : retired_manager_section;
  return [
    instructions.trim() + '\n',
    ...(role === 'worker' && mac ? [MAC_SHELL + '\n'] : []),
    ...(memory_enabled ? [] : [logs]),
  ].join('\n');
}
async function write_starting_files(folder: string, { files }: StartingHome): Promise<void> {
  for (const { path, text } of files) {
    const inside = normalize(path);
    if (inside.startsWith('/') || inside.split('/')[0] === '..')
      throw new Error(`A starting file leads out of the home: ${path}`);
    await mkdir(dirname(join(folder, inside)), { recursive: true });
    await write_when_missing(join(folder, inside), text);
  }
}

/** Says whether it wrote the file. A link counts as a file, also when its target is missing. */
async function write_when_missing(path: string, text: string): Promise<boolean> {
  try {
    await writeFile(path, text, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  }
}
async function is_new_home(folder: string): Promise<boolean> {
  const names = new Set(await readdir(folder));
  return !instruction_file_names().some((name) => names.has(name));
}

// Regular Staff sets a home up once. It creates each file or folder only when it is missing. After that
// it only takes out a retired section that still has its exact words, so an agent's own edits last.
export async function prepare_agent_home(
  folder: string,
  role: AgentHomeRole,
  mac?: boolean,
  staff = false,
  memory_enabled = false,
  starting_home?: StartingHome,
): Promise<void> {
  // Regular Staff writes its record of the checkouts of a Ticket in `logs/`.
  if (role === 'worker' || !memory_enabled)
    await mkdir(join(folder, LOGS_DIRECTORY), { recursive: true });
  const rules = join(folder, RULES_DIRECTORY);
  if (role !== 'worker') await mkdir(rules, { recursive: true });
  // The instruction files come last, so a home without one is new. A later start does not
  // bring back a file that the agent took out.
  if (await is_new_home(folder)) {
    if (starting_home) await write_starting_files(folder, starting_home);
    else if (role !== 'worker')
      for (const [name, rule] of Object.entries(starter_rules(role)))
        await write_when_missing(join(rules, name), rule);
  }
  const text = starting_home
    ? starting_home_text(starting_home, role, mac ?? process.platform === 'darwin', memory_enabled)
    : agent_home_text(role, mac, staff, memory_enabled);
  for (const name of instruction_file_names()) {
    const file = join(folder, name);
    if (!(await write_when_missing(file, text)) && memory_enabled)
      await remove_retired_sections(file).catch((error: unknown) =>
        console.warn(`Cannot take the old section out of ${file}`, error),
      );
  }
}
