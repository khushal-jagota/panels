import { ticket_type } from './ticket_type.ts';

export const planner_worker = ticket_type({
  worker_type: 'planner',
  label: 'Planner',
  line: 'Splits a large piece of work into smaller ones.',
  default_backend: 'codex',
  guidance: `Start when the direction is decided. Work out the shape of the whole and the decisions that several Tickets share. Then create those Tickets. Do not plan the inside of each one. Its own Worker does that.

## Which questions belong here

A question belongs here only if its answer shapes the whole, sets a limit between two Tickets, or starts in one Ticket and makes another one change.

Test it: **if this answer changed, must several Tickets change?** If not, leave the question to its Ticket.

Do not open the direction again because the way there is hard. If two sources really conflict, show the conflict to the User. Do not choose one quietly.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `Keep the words of the User, the decision that started this work with a link to it, and the limits. Say what is decided and what still needs a plan. Do not add a solution or a list of Tickets.`,
    },
    {
      result: 'rough_split_into_parts',
      label: 'Rough Split into Parts',
      owner: 'worker',
      instructions: `Read the sources, and look at the code or product only as far as you need. Split the work into the few parts that make it easy to understand. For each part, say what it is responsible for, why it matters and where it touches the others.

Use names from the work itself, not general phases such as "build" and "test". Do not make Tickets of the parts yet. Later answers can move the limits.`,
    },
    {
      result: 'question_tree',
      label: 'Question Tree',
      owner: 'worker',
      instructions: `List the questions that several parts share, with the most important first. Put a question under another one only if the first answer creates it. Remove each question that fails the test in "Which questions belong here".

The proposal shows only the questions, as a short outline. Do not answer them yet. If the tree is long, keep it as an HTML page in the artifacts of the Ticket and link it. Keep that one copy current from now on.`,
    },
    {
      result: 'question_answers',
      label: 'Question Answers',
      owner: 'user',
      instructions: `Prepare the answers first, then talk with the User. For each question, look at the evidence, write the best answer and say what it means for the work. If it is a matter of judgment, recommend one answer. Show other choices only if they are real.

Bring the User a small group of prepared answers at a time. They can accept, correct or discuss each one. Do not ask them to answer everything from the beginning.

Write down each decision, its reason and the parts that it affects. If a new shared question appears, add it. If a question belongs to one Ticket, move it there.

A good **Question Answers** is a summary by part, not a record of the talk. Propose it when no open question can move the limits between Tickets, or when the User chose to leave one open.`,
    },
    {
      result: 'proposed_tickets',
      label: 'Proposed Workers',
      owner: 'worker',
      instructions: `Turn the answers into the smallest set of Tickets that covers the work. For each one, give:

- its title and what is true when it is finished
- its type
- what it owns and what it leaves to others
- the shared decisions that it needs
- the questions that it must answer itself
- which Tickets it waits for.

Check the set against the parts. Each part has an owner, and no two Tickets own the same decision. If you find a shared question without an answer, bring it to the User. Do not hide a guess in a Ticket. Create nothing yet.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Create exactly the approved Tickets. Load and follow \`panels-ticket-creation\`. Give them the same Manager as this Ticket, and set which ones wait for others.

Give each Ticket only the context that changes its work, not the whole plan. Read each one back and check its title, type, Manager, Brief and what it waits for.

Report the Tickets that you created and what you checked. Do not start their work.`,
    },
  ],
});
