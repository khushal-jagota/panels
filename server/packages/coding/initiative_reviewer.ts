import { ticket_type } from './ticket_type.ts';

export const initiative_reviewer_worker = ticket_type({
  worker_type: 'initiative_reviewer',
  label: 'Initiative reviewer',
  line: 'Checks that the finished parts work as one.',
  default_backend: 'codex',
  guidance: `Several Tickets built one result. Check that result as a whole against what it was meant to do, before it goes further. Each Ticket already had its own review, so do not repeat that work.

Judge the result itself, not the reports about it. Look for problems where the parts meet: shared data, permissions, failures, and the path of a person through several parts.

Keep facts, conclusions, recommendations and claims without proof apart.

The review belongs to one exact version. If the code or the behavior changes in an important way after the review, review it again before it goes further.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `Name what the work was meant to achieve, the branch or set of changes that holds the result, the plan and Tickets behind it, where it goes next and who can allow that. Make sure that all of these exist. Do not assume that the result is ready.`,
    },
    {
      result: 'review',
      label: 'Review',
      owner: 'worker',
      instructions: `Start from what the work was meant to achieve. Use the result. Read the combined change. Test the places where the parts meet and where a failure hurts most. Use evidence that the Tickets already have, and add a check only where the combined result needs one.

You can correct a small fault if the correction is easy to see and keeps the purpose. Record it. Leave larger faults and new wishes for Feedback.

Make one HTML page in the artifacts of the Ticket. Order it by the result, not by the Tickets. It shows:

- what people have now and why it is useful
- how the parts work together, with screenshots where they help
- the exact version that you reviewed
- the evidence for the important claims
- what happens to data that already exists
- known faults, limits and what nobody proved
- your verdict: ready or not, and why.

The proposal links the page and gives the verdict and the largest risks. An approval of this stage does not allow the merge.`,
    },
    {
      result: 'feedback',
      label: 'Feedback',
      owner: 'user',
      instructions: `Talk with the User. Start with the page, your verdict and the decisions that they must make. Then let them lead.

Write down each comment in their words. Agree on what it means, what will happen with it, and if it must be done before the result goes further.

Also write down one clear decision for this version: go, go with later improvements, or not yet. Do not propose until the User agrees with the record.`,
    },
    {
      result: 'followups',
      label: 'Follow-ups',
      owner: 'worker',
      instructions: `Turn the agreed comments into Tickets. Put comments with one purpose together. Do not add work that the User did not agree to.

For each Ticket, give its title, its type, what it is for and which comments it answers. Separate what must be done before the result goes further from what can come later. Show where each comment went, also if it needs no Ticket. Create nothing yet.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Create exactly the approved Tickets, also if the User did not say go. The ones that must be done first are then the next work. Load and follow \`panels-ticket-creation\`, and read each new Ticket back.

If the User said go and nothing blocks it, bring in exactly the version that was reviewed, in the way that the repository uses. If that changes the result in an important way, stop and return to Review.

If the User did not say go, or something still blocks it, change nothing in the target.

Do not release to the people who use the product unless the User said so clearly. Report the Tickets that you created, what happened to the result, how you checked it, and what comes next.`,
    },
  ],
});
