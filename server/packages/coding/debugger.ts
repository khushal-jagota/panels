import { ticket_type } from './ticket_type.ts';

export const debugger_worker = ticket_type({
  worker_type: 'debugger',
  label: 'Debugger',
  line: 'Finds out why something is broken, before anyone fixes it.',
  default_backend: 'codex',
  guidance: `Find out what is broken and why, and define the fix. Do not make the fix. Use the evidence that suits the fault: the code, logs, a reproduction, or the product itself. Keep facts apart from conclusions.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `The **Brief** holds the report: what the person saw, where and when, and the evidence that exists. It is a starting point. It is not a diagnosis, and it can be incomplete.`,
    },
    {
      result: 'problem_understanding',
      label: 'Problem Understanding',
      owner: 'worker',
      instructions: `Work out what the person means. Read the code or reproduce the fault where that makes the report clearer. If an important fact is missing, ask one clear question.

Propose the problem in your own words, so that a reviewer can see if you understood it: what was expected, what happened instead, and under which conditions. Do not name a cause or a fix yet.`,
    },
    {
      result: 'root_cause',
      label: 'Root Cause',
      owner: 'worker',
      instructions: `Follow the problem back to the first thing that went wrong. Test other explanations that are possible. Separate the cause from the things that only made it worse and from its effects.

Find an actual cause. If doubt remains after a serious search, list the possible causes in order, say how sure you are of each, and name the next check that can decide between them.`,
    },
    {
      result: 'proposed_fix',
      label: 'Proposed Fix',
      owner: 'worker',
      instructions: `Define the smallest complete fix for the cause, at the place that owns it. Name the Tickets that it needs, what they depend on, and how to prove that the fix works. Do not add improvements that the cause does not need.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Create the Tickets that the approved Proposed Fix names, and no others. Use the type \`coder\` for a change to the code. Load and follow \`panels-ticket-creation\`. Give each one the cause, the fix and the way to prove it.

Report in a few lines: the cause, the fix, the Tickets that you created, and any doubt that remains.`,
    },
  ],
});
