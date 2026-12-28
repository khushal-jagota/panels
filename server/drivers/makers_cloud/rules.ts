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
    : 'This Ticket has no project on GitHub, so you have no code.';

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

The instructions below can name other ways: a \`panels\` program, folders and files of the home. They are not here. Use the block. These are all commands:
${[...list(PANELS_COMMANDS), ...list(OWN_COMMANDS)].join('\n')}

Files go as text, at most 200 KB for all results of one message. To show a file in a proposal, save it with file put and name it as artifacts/NAME.
${code_rules(code)}${rules ? `\n${rules}` : ''}`;
