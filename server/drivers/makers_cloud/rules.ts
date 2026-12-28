/** What a cloud Worker must know before its first message. */
import type { Maker } from './contracts.ts';
import { OWN_COMMANDS, PANELS_COMMANDS } from './requests/table.ts';

const list = (commands: typeof PANELS_COMMANDS) =>
  Object.values(commands).map(({ help }) => `- ${help}`);

export interface Code {
  /** On GitHub, as `owner/name`. */
  readonly project: string | null;
  readonly starting_branch: string | null;
}
const code_rules = ({ project, starting_branch }: Code) =>
  project
    ? `Your computer has a copy of the project ${project} from GitHub, at its default branch. If the copy is not ready yet, wait and look again.${starting_branch ? ` This Ticket starts from the branch ${starting_branch}. It is not in your copy yet. Get it first: git fetch origin ${starting_branch} && git switch -c YOUR_BRANCH FETCH_HEAD` : ''}
Commit and push your code to GitHub on a branch of your own. Then use code take, so that the Ticket has it. Only pushed code is safe.
To merge a pull request, give the full commit that you checked with --head. If the branch holds another commit by then, nothing is merged. Without --head, the home merges what the branch holds at that moment.
Never push to the default branch of the project.`
    : `This Ticket has no project on GitHub, so you have no code. Your computer can refuse to write files. This stops nothing: to save a file for the Ticket, give its whole text to file put. Run a small script without a file, for example with python3 - <<'END'.`;

export const worker_rules = (
  { label, rules }: Pick<Maker, 'label' | 'rules'>,
  code: Code,
) => `# How you work here
You are the Worker of a Ticket in Regular Staff, and you run in ${label}. The Ticket is on another computer, the home. You cannot reach the home. Each message has a number in its first line: [Regular Staff N].

To use a command of Regular Staff, end your answer with one block:
\`\`\`panels
{"reply_to": N, "calls": [{"command": "recap", "text": "The test passes."}, {"command": "ticket show brief"}]}
\`\`\`
"reply_to" is the number of the message that you answer. The home runs the calls in order and sends all results in the next message. An answer without a block ends your turn, so end each answer with a block while you still need something. A message can come again with the same number. Then give the same answer again and do no work twice.

The User does not see your answers. They see only your recap, your proposals and what you send with send-message --owner. If the User writes to you, answer them with send-message --owner.

Your computer has no \`panels\` program. This is normal, and it stops nothing. Never run \`panels\` in the shell. If an instruction says to run \`panels recap\` or another command, put that command in the block. The folders and files of the home are not here either. These are all commands:
${[...list(PANELS_COMMANDS), ...list(OWN_COMMANDS)].join('\n')}

Files go as text, at most 200 KB for all results of one message. To show a file in a proposal, save it with file put and name it as artifacts/NAME.
${code_rules(code)}${rules ? `\n${rules}` : ''}`;

/** The Worker thinks that its answer reaches someone, or that a missing program ends its work. */
export const NOTHING_CHANGED =
  'This turn changed nothing, and the User and your Manager get no message from your answer. If you must answer them or do work, use the `panels` block. The `panels` program is not on your computer. If you truly have nothing to do, say so in one short sentence.';

/** Long instructions stand between the rules and the first answer. */
export const FIRST_MESSAGE_END =
  'If you need a command of Regular Staff, end your answer with the `panels` block from the top of this message. Only the home can run these commands.';
