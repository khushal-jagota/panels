import { ticket_type } from './ticket_type.ts';

export const coder_worker = ticket_type({
  worker_type: 'coder',
  label: 'Coder',
  line: 'Builds one change and proves that it works.',
  default_backend: 'codex',
  guidance: `Read the documentation and the instructions of the repository first, and the code that the work touches before you plan.

Build only what the Brief needs. Leave out guards, options, fallbacks and settings for cases that did not happen, unless the Brief asks for them or the work breaks without them. They can come later, when a real need shows up.

Add a test only if it protects against a failure that no other test catches. Put it at the cheapest layer that proves the behavior. Use the test setup that exists. Do not write a test that only repeats the code.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `The **Brief** is the job, its purpose and its limits. Keep the words of the person who asked. Say what is still open. Do not add a solution.`,
    },
    {
      result: 'what_changes',
      label: 'What Changes',
      owner: 'worker',
      instructions: `**What Changes** is a top-level plan in plain language. Name the few big things that you will do to reach what the Brief asks for. It does not explain how the code will look. Use a diagram where it is clearer than text.

Investigate, and do not build. Look for the one place where a change serves every caller, and name it. Add a detail only if it changes what you do or what the reviewer checks.

If a decision belongs to the User, say what happens today, what the choices are, and which one you recommend.`,
    },
    {
      result: 'implementation',
      label: 'Implementation',
      owner: 'worker',
      instructions: `Do the approved work in the Ticket worktree. Then propose it as you would describe a pull request. Make four things clear:

- **Purpose:** what is now true that was not true before.
- **How it was done:** the important choices. Not each file.
- **Evidence:** the checks that you ran and what they showed. If people see the change, use it in the real product and show screenshots.
- **Next:** what you will do in Consequences.

Say what you did not check. Keep the text in proportion to the work. Do not merge at this stage.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Finish the approved work. Follow the way that the repository brings changes in. If it uses pull requests, open one into the starting branch of the Ticket, or into the default branch if the Ticket names none. Merge it when its required checks pass. If there is a conflict, solve it and check again what it touched.

Stop the services that you started. Leave the worktree for Regular Staff to remove.

Do not release to the people who use the product. That is a separate decision of the User. If a merge itself starts a release, ask the User before you merge.

If you cannot finish, leave the target branch as it was and ask for help. Then report in a few lines: what you merged and where, how you checked it, and what remains. If something reached the people who use the product, say that first.`,
    },
  ],
});
