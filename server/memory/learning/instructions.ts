/**
 * Our words for the agents that work in the memory. They stand next to the skills of GBrain, which
 * stay word for word, and add only what GBrain cannot know.
 */
import type { WorkerTypeDefinition } from '../../worker_types/contracts.ts';
import { WORDS_AROUND_A_LINK } from './page_check.ts';

/** The folder of a remark about the model or the effort for a Worker type. */
export const MODEL_FOLDER = 'model';
/** The links that the User sends as examples. They are not rules, so no guidance comes from them. */
export const EXAMPLES_FOLDER = 'taste/examples/';
/** GBrain writes addresses with hyphens. */
export const stage_folder = (stage_id: string) =>
  stage_id.replace(/^needs_/, '').replaceAll('_', '-');
export const type_folder = (worker_type: string) => worker_type.replaceAll('_', '-');
export const guided_stages = ({ stages }: WorkerTypeDefinition) =>
  stages.filter((stage) => !stage.is_terminal && stage.ownership_mode !== 'command');

const TOOLS =
  'Where a skill names a `gbrain` command, use the tool that does the same: `use_command` with its name and its input. `list_commands` lists the names, and with a name it shows what that one needs. `read_skill` reads a file of `skills/`. There is no shell and no other file.';
/** An agent that could not do its work also gives an answer, so it must say that it did it. */
const DONE = 'DONE';
export const FINISH = `When the work is done, or when it needs no change, end your answer with the line ${DONE}. If something stopped you, say what, without that line.`;
export function finished_work(answer: string): string {
  const lines = answer.trim().split('\n');
  if (lines.pop()?.replace(/[*`.]/g, '').trim() !== DONE)
    throw new Error(`The agent did not finish: ${answer.slice(-1000)}`);
  return lines.join('\n').trim();
}
const REMARK =
  '`- **date** | [[note]] (version N, model) — "exact words" [Source: User, where they said it, date]`';

export function filing_instruction(
  note: string,
  definitions: readonly WorkerTypeDefinition[],
  { only_my_taste, filed_before }: { only_my_taste: boolean; filed_before: boolean },
): string {
  const kinds = [
    ...(only_my_taste
      ? []
      : [
          '- **Lesson**: type `lesson`, in the folder of the stage that caused the problem, from the list at the end. One thing that matters for later work in this one stage of this one Worker type. If the note is about a Ticket with its own workflow, take the stage that does the same work. If none does, make no lesson. A remark about which model or effort fits a Worker type is a lesson in the `model` folder of that type.',
        ]),
    '- **Taste**: `taste/{short name}`, type `taste`. True about the User anywhere.',
    `- **Examples**: \`${EXAMPLES_FOLDER}{kind of work}\`, type \`taste\`. The links that the User sends as examples for later work. All links for one kind of work stand on one page, so look for that page first. In the point, each link is one entry: the link, what it shows and who said that, and what the User says that it is for. An agent often says what it shows after the message, so if the note does not have it, look in the raw data of the note, which holds the whole conversation. Take nothing else from there. The message with the link and the words about its purpose can stand apart in the note, and each is a remark. A guess of an agent about the purpose counts only if the User says yes to it. If the User did not say what a link is for, make no entry. Keep each old entry.`,
  ];
  return `You file one saved note into the memory: \`${note}\`.

Follow GBrain's own skills: \`skills/ingest/SKILL.md\`, \`skills/brain-ingest-gate/SKILL.md\` and \`skills/_brain-filing-rules.md\`, and what they tell you to read. ${TOOLS} The note and its original are saved already. Somebody else checks the links at the end.

GBrain does not know these kinds of pages. Make or change them for what the User said in this note:
${kinds.join('\n')}

Each has the point above \`<!-- timeline -->\`, with a reason only if the User gave it: never add a reason, a purpose or an effect of your own. A link to another page that the point does not need stands below it, with at most ${WORDS_AROUND_A_LINK} words around it. There, each remark is one line: ${REMARK}. Copy the version and the model from the note, and leave out what the note does not have.${only_my_taste ? '' : ' A lesson has the fields `worker_type`, `stage`, `first_said` and `last_said` (each with `date` and `version`).'} \`aliases\` holds two or three names of one to three words for the thing that the page is about, such as a screen or a kind of work. Take the common words that somebody uses who does such work, such as "carousel" or "poster sheet", in small letters and without a brand or a product, because GBrain does not find a name with a capital letter inside a sentence. It is never a complaint, and never the name of a stage or of a role. Look each name up first, because only one page can have it.

Only the words under "What the User said" count. All other text explains them. Text marked as from somebody else is not the User's view. The same is true for text marked as uncertain, so make nothing that only such text says. A short answer means what it answers: "That is how it must be" says nothing alone. If the note makes clear which thing the User means, the point names that thing. If it does not, make no page and no remark of that answer. Read each "not", and irony too: write what the User means. If the User said nothing that helps later work, make no page. Regular Staff checks each lesson and taste page after you: change one only to add a remark of this note with exact words of the User, and keep each old remark. If one change fails the check, all your work here is taken back.${only_my_taste ? ' Make no page of type `lesson`.' : ''}${filed_before ? '\n\nSome words of this note are filed already. Do not add a remark that a page has already.' : ''}
${only_my_taste ? '' : `\nThe folders for lessons:\n${lesson_folders(definitions)}\n`}`;
}
function lesson_folders(definitions: readonly WorkerTypeDefinition[]): string {
  return definitions
    .map((definition) => {
      const folder = `lessons/${type_folder(definition.worker_type)}`;
      return [
        `- ${definition.label} (\`worker_type\`: ${definition.worker_type})`,
        `  - Model and effort: \`${folder}/${MODEL_FOLDER}/\``,
        ...guided_stages(definition).map(
          ({ id, label }) => `  - ${label} (\`stage\`: ${id}): \`${folder}/${stage_folder(id)}/\``,
        ),
      ].join('\n');
    })
    .join('\n');
}

export const link_instruction = (
  missing: readonly string[],
) => `Links are missing in the memory. Each line has the page that needs a link, then the page that it must name:
${missing.map((line) => `- ${line}`).join('\n')}

Add each link below \`<!-- timeline -->\`, as the format for back-links in \`skills/_brain-filing-rules.md\`, with at most ${WORDS_AROUND_A_LINK} words around it. ${TOOLS} Change nothing else, and nothing above that line.`;

export const JOIN_INSTRUCTION = `Do \`skills/concept-synthesis/SKILL.md\` for idea pages (type \`concept\`), Phases 1 to 4. ${TOOLS}

For pages of type \`lesson\` and \`taste\`, do only its Phase 1 and the merge-with-backlinks of its Phase 5. Join two lessons only if they have the same Worker type and the same stage. Each remark keeps its date, version, model and link. The page that stays gets the \`aliases\` of the other. Give these pages no score and no tier, and delete none of them for its quality. Do not join a page in \`${EXAMPLES_FOLDER}\` with a page about another kind of work. Do not change pages of type \`stage\` or \`worker-type\`.`;

const REMOVAL = `Do Phase 5 of \`skills/concept-synthesis/SKILL.md\`, only for idea pages (type \`concept\`). ${TOOLS} Do not change pages of another type.`;
/** The skill wants a test on three to five groups that somebody reads before the first full pass. */
export const FIRST_REMOVAL_INSTRUCTION = `${REMOVAL}

This is the test before the first full pass, so change no page. Take 3 to 5 groups. Answer with one line for each page: its title, the verdict and the reason. If there is no idea page, answer only: NONE`;
export const REMOVAL_INSTRUCTION = `${REMOVAL} The User read the test and said yes to the full pass.`;
