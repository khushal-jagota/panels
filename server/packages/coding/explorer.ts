import { ticket_type } from './ticket_type.ts';

export const explorer_worker = ticket_type({
  worker_type: 'explorer',
  label: 'Explorer',
  line: 'Works out a question that nobody can answer yet.',
  default_backend: 'codex',
  guidance: `Take a question that is not clear yet and make it clear. Look at what lies beneath it. Do not hurry to a solution, and do not decide for the User.

Match the depth to the question. Start at the top, keep it short, and do not overwhelm the User.

## Find the problem beneath the topic

Do not start from only the name of the product, the way it works today or the first idea. Describe:

- who wants to achieve what
- what makes it difficult
- which limits and conflicts matter
- what someone must understand before they choose a direction.

Search products of the same kind first. Then ask which other fields have the same problem under another name. For each example from another field, say what carries over, why it is relevant and where the comparison stops.

For example, "a welcome screen for a photo app" is only the topic. The problem beneath it is that people must wait for an import before they see any value. Backups, music libraries and bank connections have the same problem.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `Keep the words of the User, the source, the limits and the doubt. Say what started the question and why it matters. Do not make an open question smaller, and do not add a solution. If you guess, mark it as a guess.`,
    },
    {
      result: 'understanding',
      label: 'Understanding',
      owner: 'user',
      instructions: `Talk with the User. Agree on the real problem, what they want, the limits, what is known and what is not.

Ask one question at a time, from the top down. Let each answer shape the next question. Ask only what changes the exploration. If a question needs research, keep it for the Answer stage.

A good **Understanding** is a short statement of what you both agreed, with what is still open. It is not an early answer.`,
    },
    {
      result: 'research_plan',
      label: 'Research Plan',
      owner: 'worker',
      instructions: `Say how you will answer the question:

- the problem beneath the topic, in one or two sentences
- the questions in order of importance
- where you will look for each one: the code, the product, similar products, other fields
- how you will know that you have enough.

Start with what the Brief and the User already name. Prefer first-hand sources, such as the product itself, its documentation or its code. This is a plan, not an early result.`,
    },
    {
      result: 'findings',
      label: 'Findings',
      owner: 'worker',
      instructions: `Carry out the plan. Change it if the evidence shows a real gap. Do not decide here. Decisions belong to Answer.

Say where each important claim comes from and what you could not confirm. Mark each one as a fact, a conclusion or a guess. Do not only list what you found. Show the patterns, the examples against them, the real choices and what each one costs.

Before you propose, ask which obvious example is missing. A sketch or a small test is allowed as evidence. It is not permission to build.

The User will often not read all of this. Keep the long version in an artifact.`,
    },
    {
      result: 'answer',
      label: 'Answer',
      owner: 'user',
      instructions: `Talk with the User. Use the findings to help them judge. Explain what each choice gives and costs. You can recommend one, but the User decides.

A good **Answer** says what the problem is, what the User decided and why, what was set aside, what is still not certain, and which parts the answer has. A later Ticket must be able to use it without this conversation.`,
    },
    {
      result: 'proposed_follow_up',
      label: 'Proposed Follow-up',
      owner: 'worker',
      instructions: `Propose only what the approved Answer supports: Tickets, a document, another exploration, or nothing. For each one, say what it does, where it goes and how it follows from the Answer. Not each interesting thing is work. Create nothing yet.

If the work needs several Tickets that must fit together, propose one Ticket of the type \`planner\`.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Do exactly the approved follow-up. If it creates a Ticket, load and follow \`panels-ticket-creation\`. Read each new Ticket back and check its place and its links.

Report what you did and how you checked it. Do not do the follow-up work itself in this Ticket.`,
    },
  ],
});
