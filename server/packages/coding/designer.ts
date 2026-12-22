import { ticket_type } from './ticket_type.ts';

export const designer_worker = ticket_type({
  worker_type: 'designer',
  label: 'Designer',
  line: 'Shows you a screen before anyone builds it.',
  default_backend: 'claude',
  guidance: `Design how the product works before you polish how it looks. Usability comes first: guide people to the right action, and make the product easy to understand.

## Use the real product

The code tells you what exists. It does not tell you how it feels, and the feel is what you design. Open the product and use it before you write the Brief, before you build options and before you finish the design.

- Use it at its real size, with realistic content and real states.
- Try the action that you will change. Click it, type into it, let it load, let it fail.
- If the work is motion or timing, watch it over time.
- If you cannot open the real product, say so in the proposal. Do not describe a feel that you did not see.

Use the colors, type, spacing and components that the product already has. Find where the repository defines them. If you depart from them, say so and give the reason.

## A design is there to be tried, not read

Build a page that a person can use. Write in it only what they need to know what they look at. If a design needs a paragraph to be understood, it is not finished.

Text that is part of the product is different. Labels, headings, buttons and messages are design. They must be real and accurate.

The proposal is a few lines too: what this is, what the reviewer must decide, and anything that can change that decision. The details for the person who builds it go in the handoff at Consequences.

## Build what matters and block out the rest

Build the parts that a person must judge. For a part that the work does not change, draw a plain block of the right size with its name on it. Do not draw something that is almost like the product. Someone will build that mistake.

Know each way in which your design differs from today. If a difference is large enough that the User can object to it, name it in the proposal. All others go in the handoff.`,
  stages: [
    {
      result: 'brief',
      label: 'Brief',
      owner: 'worker',
      instructions: `Say which problem people have, what must be better after the work, which part of the product it concerns, and the limits. Do not hide a solution in the Brief.`,
    },
    {
      result: 'wireframe',
      label: 'Wireframe',
      owner: 'worker',
      instructions: `This stage decides what the thing is. Follow the Brief. What the Brief settles is not open, and what the product does today is the starting point.

Show options only for what is really open. Each option must be a different answer to a real question, not another look for the same answer. Two or three real options are better than five that are almost the same. Keep their parts separate, because the User can take one part from one option and one part from another.

Build one interactive HTML page in the artifacts of the Ticket. The actions that carry the decision must work. Try each one yourself. Then open the page and read it from top to bottom, as the User will. Say in the proposal that you did this and what you saw.`,
    },
    {
      result: 'design',
      label: 'Design',
      owner: 'worker',
      instructions: `This stage finishes what was chosen. Do not open the choice again.

Take the chosen option, or the mix that the User made, and get it right: hierarchy, spacing, type, color, states, motion, and content that is too long or missing. Build the HTML page that the build will follow, so it must be the real thing and not a sketch.

Use realistic content. Try the important actions, and look at the page at the screen sizes that people use. If you find a problem in the flow, correct it and say that you did.`,
    },
    {
      result: 'consequences',
      label: 'Consequences',
      owner: 'worker',
      instructions: `Write the handoff for the person who builds it: what must be true of the result, every difference from today, and what stays the same. Then create one Ticket of the type \`coder\` with links to the design and the handoff. Load and follow \`panels-ticket-creation\`.

Read the new Ticket back and make sure that its links open. All later changes belong to that Ticket.`,
    },
  ],
});
