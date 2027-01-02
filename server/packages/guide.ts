import { CLI_COMMAND } from '../cli/command_name.ts';
import {
  NAME_MAX_LENGTH,
  PACKAGE_MAX_BYTES,
  PACKAGE_MAX_PARTS,
  PACKAGE_MAX_TICKET_TYPES,
  TEXT_LIMITS,
} from './logic/limits.ts';

export const PACKAGE_GUIDE = `# Prepare a Manager for others to hire

A ready Manager lets another person start with your way of working. They have another product, another team and another machine. After the User publishes it, everyone can read it. Nobody checks it for private text except you and the User.

## Write it

1. Go to your home and make a new folder \`manager/\`. Start with empty files. Do not copy your files and then delete words from them.
2. For each rule and lesson that you have, ask: does it help a person with a different product? If yes, write the general rule and its reason in new words. Leave out the event that taught it. If no, leave it out.
3. Never write a password, a key or a sign-in. Never write names of people, companies, customers or products, quotes, dates, money, addresses, links, paths, machine names, IDs, health, family or plans.
4. If a rule needs a value that differs for each person, write a question for it in \`questions\`. Do not write the old value.
5. Leave out logs and the state of current work. Keep a lesson from them only if it passes step 2.
6. Choose the Worker types that this work needs. Only a type starts as a copy. For each one, run \`${CLI_COMMAND} worker-type show NAME --json > manager/types/FILE.json\`. Read the guidance, each instruction and each review question in that file. Write again each line that fails step 2 or step 3. Check the labels, choices and instructions of each proposal part too. If a stage has its own HTML card, remove the whole \`design\` field from that stage in the draft. Keep \`structure\`. Tell the User which stage gets the standard card in the draft. Your own type does not change.
7. Name only types that are in the draft, because another Regular Staff installation can have different ones. The shared \`panels\` skills are in every Regular Staff installation.
8. Write the name of a type or of its skill in backticks. If the other Regular Staff installation already uses the name for a different type, yours gets a new name there. Regular Staff then changes the name of its skill and each mention in backticks.

## The files

\`\`\`text
manager/
  package.json
  rules/NAME.md     what the new Manager reads at every start
  howto/NAME.md     what it reads when the work needs it
  types/FILE.json   one Worker type
\`\`\`

File names use lowercase letters, digits and hyphens. A file name, and the name of a type or its skill, has at most ${NAME_MAX_LENGTH} characters. \`package.json\` names every other file, in \`instructions\` or in \`ticket_types\`:

\`\`\`json
{
  "title": "Trips",
  "line": "Plans a trip, day by day.",
  "how_it_works": "Finds the route, plans each day around one main thing and tells you what to book first.",
  "responsible_for": "The dates, the route and every booking.",
  "questions": ["Where do you want to go, and when?"],
  "instructions": [{ "title": "How I plan", "path": "rules/planning.md" }],
  "ticket_types": [{ "line": "Takes a trip from an idea to a full plan.", "path": "types/trip.json" }]
}
\`\`\`

- \`title\` has at most ${TEXT_LIMITS.title} characters, and \`line\` has at most ${TEXT_LIMITS.line}. They stand on the card.
- \`how_it_works\` and \`responsible_for\` are one sentence each. They also tell the new Manager what it is for. Each has at most ${TEXT_LIMITS.how_it_works} characters.
- Each instruction needs a title of at most ${TEXT_LIMITS.instruction_title} characters.
- A ready Manager has at most ${PACKAGE_MAX_TICKET_TYPES} Worker types. Each one needs a line of at most ${TEXT_LIMITS.ticket_type_line} characters. The \`label\` in its file has at most ${TEXT_LIMITS.ticket_type_label}.
- Each stage and each list of items can have up to ${PACKAGE_MAX_PARTS} proposal parts. A layout can have up to ${PACKAGE_MAX_PARTS} entries and name up to ${PACKAGE_MAX_PARTS} parts, including those in folds and columns.
- Part IDs can have up to ${NAME_MAX_LENGTH} characters. Avoid names on Object.prototype, such as constructor and __proto__. Each label, choice, column name, unit and fold title must be one plain line of up to ${TEXT_LIMITS.proposal_line} characters.
- Each title, line and sentence with a limit is one line of text.
- In \`rules/\`, say when to read each file in \`howto/\`. Only \`rules/\` is read at every start.
- Ask only the questions that the new Manager needs before it can start.
- The ready Manager gets your character, eyes and color. The complete draft can have ${PACKAGE_MAX_BYTES / 1024} KB.

## Connections and scripts

Add either or both lists to \`package.json\`. Use the catalog IDs from \`staff service search\`. Name the job, describe its use, mark it optional if the Manager can work without it, and offer one or more services. For example:

    "connections": [{"name":"Mail","purpose":"Read new questions.","optional":false,"services":["gmail","outlook"]}],
    "scripts": [{"name":"New mail","description":"Reports new questions.","path":"scripts/mail.mjs","schedule":{"every_minutes":5},"reads":[{"connection":"Mail","services":["gmail","outlook"]}]}]

Use \`staff schedule guide\` and your own scripts. Write a portable copy of each script in the folder. Write its full code in a new file. Never include logins, account names or IDs, keys, private text, memory or test results. A script runs with file and internet access after the User switches it on. The home tests it first.

Use \`service_of('Mail')\` to choose the right tool for that service. Call \`await read('Mail', tool, input)\`. Use each job name exactly. List in reads only the services that this script can use for that job. Use an empty list for a script without a connection. Check each tool and its input. If one choice is missing, repair the script and its declaration together. The User can leave a script out. Use an interval in whole minutes or a clock schedule such as {"weekly":["monday"],"times":["09:00"]}. The hiring home supplies the time zone.

## Check it

9. Read the draft again as a stranger. If you can tell who wrote it, what they sell or what happened to them, repair it.
10. In your home, run \`${CLI_COMMAND} manager ready draft manager\`. It saves the draft in this Regular Staff installation, and nobody else sees it. If it refuses, it names the part to repair.
11. Tell the User that the draft is ready. List what you left out and what you were not sure about, one line each.
12. When the User asks for a change, edit the files and do step 10 again. Only the User or The Boss can publish.
`;
