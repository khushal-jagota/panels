import { ticket_type } from './ticket_type.ts';

const IMPLEMENTATION_CARD = `<style>
.tops{display:flex;flex-wrap:wrap;gap:6px 20px}
.top{display:flex;align-items:center;gap:7px}
.top b{color:var(--strong);font-size:14px;font-weight:600;line-height:20px}
.mark{width:16px;height:16px;border-radius:50%;display:grid;place-items:center;flex:none;background:var(--bad)}
.mark svg{width:10px;height:10px;fill:none;stroke:#fff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.yes,.top[data-value="Yes"] .no{display:none}
.top[data-value="Yes"] .yes{display:block}
.top[data-value="Yes"] .mark{background:var(--good)}
section{margin-top:18px}
details{margin-top:18px}
summary{cursor:pointer;color:var(--quiet);font-size:13px}
details[open] summary{margin-bottom:6px}
.screens .sp-images[data-as="strip"] :is(figure, img){width:auto}
.screens .sp-images[data-as="strip"] figure{width:min-content}
.screens .sp-images[data-as="strip"] img{height:160px;max-height:none;object-fit:contain}
.screens .sp-images[data-as="single"] img{max-height:200px}
</style>
<div class="tops">
<div class="top" data-value="{{done}}">
<span class="mark"><svg class="yes" viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg><svg class="no" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></span>
<b><span class="yes">Done</span><span class="no">Not done</span></b>
</div>
{{#tests}}<div class="top" data-value="{{tests}}">
<span class="mark"><svg class="yes" viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg><svg class="no" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></span>
<b><span class="yes">Tests green</span><span class="no">Tests not green</span></b>
</div>{{/tests}}
</div>
{{#missing}}<section><small>What is missing</small><part name="missing"></part></section>{{/missing}}
<section><small>Intent</small><part name="intent"></part></section>
<section><small>How it was done</small><part name="how"></part></section>
{{#unchecked}}<section><small>Not checked</small><part name="unchecked"></part></section>{{/unchecked}}
<section class="screens"><part name="screens"></part></section>
<section><small>If you approve</small><part name="yes"></part></section>
{{#more}}<details><summary>See more</summary><part name="more"></part></details>{{/more}}
`;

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
      structure: [
        {
          id: 'plan',
          kind: 'text',
          label: 'What changes',
          max_characters: 1300,
          guidance:
            'At most about 180 words. The big things that will change, in plain language, and each decision that you need, with your pick. Say here what is not certain yet.',
        },
        {
          id: 'more',
          kind: 'text',
          label: 'See more',
          optional: true,
          max_characters: 800,
          guidance:
            'At most six short lines of detail, or one link to an HTML or Markdown page. A decision or a fault never stands only here.',
        },
      ],
      design: {
        layout: [
          {
            part: 'plan',
            label: false,
          },
          {
            fold: 'See more',
            parts: ['more'],
          },
        ],
      },
    },
    {
      result: 'implementation',
      label: 'Implementation',
      owner: 'worker',
      instructions: `Do the approved work in the Ticket worktree. Then propose it as you would describe a pull request. If people see the change, use it in the real product and show screenshots.

Keep the card short. The checks and the choices that matter go in See more, or in one page that it links.

Say what you did not check. Keep the text in proportion to the work. Do not merge at this stage.`,
      structure: [
        {
          id: 'done',
          kind: 'choice',
          label: 'Done',
          options: ['Yes', 'No'],
          guidance:
            'Yes only if everything in What Changes is built and checked. If something is missing, or you found a fault that is still open, choose No.',
        },
        {
          id: 'tests',
          kind: 'choice',
          label: 'Tests green',
          optional: true,
          options: ['Yes', 'No'],
          guidance:
            'Yes only if every test and required check that you ran on the last commit has finished and passed. No if one fails or still runs, and say which in What is missing or Not checked. Leave it out if the change needs no test and no check ran.',
        },
        {
          id: 'missing',
          kind: 'text',
          label: 'What is missing',
          optional: true,
          max_characters: 300,
          guidance:
            'Only with No. One or two sentences: what is missing or still wrong, and what you need.',
        },
        {
          id: 'intent',
          kind: 'text',
          label: 'Intent',
          max_characters: 400,
          guidance:
            'One to three sentences: why we made this change, and what is different now for the person who uses it.',
        },
        {
          id: 'how',
          kind: 'text',
          label: 'How it was done',
          max_characters: 600,
          guidance:
            'Two to four sentences, top level. Name the modules that the change touches or links into, and treat each as a black box: say what it does for this change, not how it works inside.',
        },
        {
          id: 'unchecked',
          kind: 'text',
          label: 'Not checked',
          optional: true,
          max_characters: 300,
          guidance:
            'One or two sentences: what you did not test and what can still be wrong. Leave it out only if nothing is open.',
        },
        {
          id: 'screens',
          kind: 'images',
          label: 'What it looks like',
          optional: true,
          max: 4,
          guidance: 'Only if the change can be seen: pictures of the real result.',
        },
        {
          id: 'yes',
          kind: 'text',
          label: 'If you approve',
          max_characters: 150,
          guidance:
            'One or two short sentences, in plain words: what a yes starts, and what it does not do yet. Example: "I merge it. It is not released yet." If nothing merges, say what happens instead. With No, say also what happens to the missing part, or that it stays as it is. Name no stage and no branch.',
        },
        {
          id: 'more',
          kind: 'text',
          label: 'See more',
          optional: true,
          max_characters: 800,
          guidance:
            'At most six short lines: how you checked it. For more than that, give one link to an HTML or Markdown page. A fault, a decision or an untested thing never stands only here.',
        },
      ],
      design: { html: IMPLEMENTATION_CARD },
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
