/** What `panels package guide` prints. The User approves every change to this text. */
import {
  NAME_MAX_LENGTH,
  PACKAGE_MAX_BYTES,
  PACKAGE_MAX_TICKET_TYPES,
  TEXT_LIMITS,
} from './logic/limits.ts';

export const PACKAGE_GUIDE = `# Turn yourself into a package

A package lets a stranger start with your way of work. They have another product, another team and another machine. After the User publishes it, everyone can read it. Nobody checks it for private text except you and the User.

## Write it

1. Go to your home and make a new folder \`package/\`. Start with empty files. Do not copy your files and then delete words from them.
2. For each rule and lesson that you have, ask: does it help a person with a different product? If yes, write the general rule and its reason in new words. Leave out the event that taught it. If no, leave it out.
3. Never write a password, a key or a sign-in. Never write names of people, companies, customers or products, quotes, dates, money, addresses, links, paths, machine names, IDs, health, family or plans.
4. If a rule needs a value that differs for each person, write a question for it in \`questions\`. Do not write the old value.
5. Leave out logs and the state of current work. Keep a lesson from them only if it passes step 2.
6. Choose the types of Ticket that this work needs. Only a type starts as a copy. For each one, run \`panels worker-type show NAME --json > package/types/FILE.json\`. Read the guidance, each instruction and each review question in that file. Write again each line that fails step 2 or step 3. Your own type does not change.
7. Name only types that are in the package, because another Panels can have different ones. The shared \`panels\` skills are in every Panels.
8. Write the name of a type or of its skill in backticks. If the other Panels already uses the name for a different type, yours gets a new name there. Panels then changes the name of its skill and each mention in backticks.

## The files

\`\`\`text
package/
  package.json
  rules/NAME.md     what the new Manager reads at every start
  howto/NAME.md     what it reads when the work needs it
  types/FILE.json   one type of Ticket
\`\`\`

File names use lowercase letters, digits and hyphens. A file name, and the name of a type or its skill, has at most ${NAME_MAX_LENGTH} characters. \`package.json\` names every other file, in \`instructions\` or in \`ticket_types\`:

\`\`\`json
{
  "title": "Trips",
  "line": "Plans a trip, day by day.",
  "how_it_works": "Finds the route, plans each day around one main thing and tells you what to book first.",
  "responsible_for": "The dates, the route and every booking.",
  "goal": "What the new Manager is for.",
  "questions": ["Where do you want to go, and when?"],
  "instructions": [{ "title": "How I plan", "path": "rules/planning.md" }],
  "ticket_types": [{ "line": "Takes a trip from an idea to a full plan.", "path": "types/trip.json" }]
}
\`\`\`

- \`title\` has at most ${TEXT_LIMITS.title} characters, and \`line\` has at most ${TEXT_LIMITS.line}. They stand on the card. \`goal\` has no limit.
- \`how_it_works\` and \`responsible_for\` are one sentence each, with at most ${TEXT_LIMITS.how_it_works} characters.
- Each instruction needs a title of at most ${TEXT_LIMITS.instruction_title} characters.
- A package has at most ${PACKAGE_MAX_TICKET_TYPES} types of Ticket. Each one needs a line of at most ${TEXT_LIMITS.ticket_type_line} characters. The \`label\` in its file has at most ${TEXT_LIMITS.ticket_type_label}.
- Each title, line and sentence with a limit is one line of text.
- In \`rules/\`, say when to read each file in \`howto/\`. Only \`rules/\` is read at every start.
- Ask only the questions that the new Manager needs before it can start.
- Your character, eyes and color go with the package. The complete package can have ${PACKAGE_MAX_BYTES / 1024} KB.

## Check it

9. Read the package again as a stranger. If you can tell who wrote it, what they sell or what happened to them, repair it.
10. In your home, run \`panels package draft package\`. It saves the draft in this Panels, and nobody else sees it. If it refuses, it names the part to repair.
11. Tell the User that the draft is ready. List what you left out and what you were not sure about, one line each.
12. When the User asks for a change, edit the files and do step 10 again. Only the User can publish.
`;
