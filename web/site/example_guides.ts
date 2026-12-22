export interface GuideStage { name: string; text: string; paired?: true; questions?: string[]; }
export interface ExampleGuide {
  /** In the order of the workers in `examples.ts`. "Done" follows the last stage. */
  workers: { guidance?: string; stages: GuideStage[] }[];
  instructions: { title: string; text: string }[];
}

/** What stands inside each example on the packages page. */
export const EXAMPLE_GUIDES: Readonly<Record<string, ExampleGuide>> = {
  "coding": {
    workers: [
      {
        guidance: "# Coding ticket stages\n\n### The stages\n\nEach stage is named for what the ticket needs next; your step is to give it that. The visible sequence is **Brief → What Changes → Implementation → Consequences → Done**.\n\n### How to complete ticket stages effectively\n\nWhen a Ticket names a starting branch, use it as the default pull request target. Follow explicit Ticket instructions that name another target.\n\nNote: Read the repository documentation early for context, and read the relevant code before the What Changes proposal.\n\nTest admission: Add a test only when it protects a distinct failure risk that existing coverage does not already prove. State that risk and the coverage gap in the implementation evidence. Use the cheapest layer that faithfully proves the behavior, reuse existing fixtures and browser hosts, and replace redundant assertions or matrix cases rather than accumulating them. A new connected case or browser host needs a concrete explanation of the boundary it proves and its measured execution cost. Retain real browser or backend connections when cheaper tests cannot prove them. Do not add tests that merely mirror implementation, or tests for reversible, low-impact changes without a meaningful failure risk. Test counts and line counts are evidence for review, not quotas.",
        stages: [
          { name: "Brief", text: "- **needs\\_brief** — needs its **Brief**: the job, its purpose, and its boundaries." },
          { name: "What Changes", text: "- **needs\\_what\\_changes** — needs **What Changes**: what needs to change.\n- **needs\\_what\\_changes** — a good **What Changes** names what needs to change to achieve what the Brief outlines, in plain language. It does not need to explain how we will do those things. Where the data comes from is useful here, the structure of the function is not. Use system diagrams where they are clearer than text.\n\n  Settle anything whose answer changes what we do or guard. Investigate, do not build. Leave anything that only changes how the work gets done. Mention guards, added machinery, commitments, or limits where relevant, with their reasons. Say plainly what the Ticket cannot establish. Include one sentence on what we will prove and why.", questions: ["Does it name anything that the Brief did not ask for?"] },
          { name: "Implementation", text: "- **needs\\_implementation** — needs its **Implementation**. Implementation performs the approved work, and proposes a concise, reviewable package with concrete evidence.\n- **needs\\_implementation** — do the actual work then propose a package similar to a PR. Where work is non-trivial, dogfood the work in the browser and capture evidence of success. Use the Ticket worktree and branch that Panels supplies. Workers handle repository setup, commits, pushes, pull requests, and approved merges. Panels owns workspace creation and removal. New activity on an ended Ticket starts a fresh seven-day wait. Make 4 things clear:\n\n  - **Intent:** the outcome of the ticket this work fulfills.\n  - **How it was done:** the important work and choices that produced the result. Include diagrams or pictures when they improve understanding.\n  - **Evidence of completion:** show or link the final artifact where there is one, plus the relevant verification. For visual or interactive work, show screenshots or PNGs of the real output when appropriate rather than only saying it was checked.\n  - What will be done in Consequences.\n\n  Keep the package proportionate to the work. These are review principles, not mandatory headings or a mechanical checklist.", questions: ["Is the evidence from the real system, or only from test data?","Does each new test protect a risk that no other test covers?","Do the docs say what the product does now?"] },
          { name: "Consequences", text: "- **needs\\_consequences** — needs its **Consequences**. It performs only the applicable merge, follow-up, and bookkeeping, then proposes a concise, verified report. It never deploys to production: that is the user’s action, or the Chief’s on the user’s behalf, even if an instruction appears to ask for a release.\n- **needs\\_consequences** — complete the repository-defined integration route and stop your services before proposing **Consequences**. Leave the Ticket worktree and files for Panels to remove. For a branch-based route, bring the current target base into the feature branch, clean merges or things where your work wasn't affected don't require re-verification, if there is significant overlap or you believe re-verification is necessary, then advance the target only after its checks pass. Fix any issues here and record evidence. A failed attempt leaves the target unchanged and keeps its exact continuation point visible. If integration cannot finish, keep the Ticket at `needs_consequences` and request user help. Deployment remains a later user action. If a test requires deployment, request user help. A good **Consequences** is a short, verified report of success and how it was checked. Name every merge you performed and the branch it landed on. If anything you did reached production, say so in the report and say it before anything else, even if it was asked for: a release is a reportable event, and a supervisor who has to discover one from a deploy log has been left in the dark." },
        ],
      },
      {
        guidance: "# Debugging ticket stages\n\nThis Worker works out what bug is being described, finds its structural cause, and defines the implementation handoff. It owns the investigation and uses whichever evidence fits the bug. Keep facts distinct from inference and conclusions concise.",
        stages: [
          { name: "Brief", text: "### needs\\_brief — receive the bug report\n\nThe Brief should describe the reported bug, its context, and any evidence already available. Treat it as the starting point to interpret, not necessarily a complete description and not as the diagnosis." },
          { name: "Problem Understanding", text: "### needs\\_problem\\_understanding — understand the reported problem\n\nWork from the Brief to understand what problem the user means. Resolve unclear references or missing context; inspect code, dogfood, or reproduce only where that helps clarify the report. If essential information is unavailable, request it with a bounded question.\n\nPropose the problem in your own words so the user can check that you understood it. State the relevant expected and observed behavior and conditions where known, but do not diagnose the cause or suggest a fix yet." },
          { name: "Root Cause", text: "### needs\\_root\\_cause — establish why it is broken\n\nTrace the confirmed problem to the earliest broken contract, invariant, or system boundary. Test plausible alternatives and separate the root cause from contributing conditions and symptoms. If a system is incorrect, find where and why.\n\nAn actual cause is expected. If genuine uncertainty remains after reasonable investigation, give ranked hypotheses, confidence, and the next discriminating check." },
          { name: "Proposed Fix", text: "### needs\\_proposed\\_fix — define the fix\n\nDerive the smallest coherent fix from the cause, at the boundary that owns it. Name the required implementation Tickets and relevant dependencies or verification. Do not implement the fix or add unrelated redesign." },
          { name: "Consequences", text: "### needs\\_consequences — hand off\n\nLeave a short orientation to the diagnosis, solution, outstanding implementation work, and any residual uncertainty. Make sure to create any tickets before closing out" },
        ],
      },
      {
        guidance: "# Product design\n\nDesign how the product works before polishing how it looks. Optimize above all for usability: guide people toward the intended actions with effective hierarchy, make the product and its behavior understandable, and let the design reflect its purpose. Simplicity can help, but is not the definition of usability.\n\n## Use Anthropic design craft when necessary\n\nUse `frontend-design` as necessary for hierarchy, rhythm, restraint, and interface craft. Preserve the approved direction and the house style.\n\n`assets/tokens.css` takes precedence over `frontend-design` guidance for every color, radius, duration, spacing step, border width, size, and font value.\n\n## Experience the work, at every Stage\n\nInspecting the repository tells you what exists. It does not tell you how the thing feels, and feel is what you are designing. Open the real surface, use it, and watch it — before you write the Brief, before you build options, and before you refine the chosen one.\n\n- Use the actual product, at the actual size, with real content and real states.\n- Exercise the interaction you are changing. Click it, type into it, let it load, let it fail.\n- Where the work is motion or timing, watch it over time. A check of the markup passes on an animation that looks wrong.\n- When you cannot reach the real surface, say so in the proposal. Never describe a feel you have not felt.\n\n## Placeholders, in the Wireframe and the Design\n\nBuild what matters to experiencing the thing being designed. Place everything else. The test is how much something matters to the experience, not fidelity, and it is the same test at both Stages.\n\nThe user's own examples carry the rule:\n\n- If the conversation is what you are designing, the sidebar does not need to be built. A black placeholder block in the animation is likely fine.\n- If the model picker is out of scope, clicking the model opens a blocked-out popover with placeholder text saying something like \"as in the main product\".\n\nSo hold the things being judged, and use placeholders for what is out of scope, according to how much each one matters to experiencing the wireframe or the design.\n\n## Copy is not the deliverable\n\nThe artifact is there to be experienced, not read. Writing in it is a failure, not a service. The\nuser has said this plainly: they do not want to read your designs, they want to experience them.\n\nWrite only what they need in order to know what they are looking at, and at most one line for a\ndecision you need from them. Then stop. As a working target, aim for a tenth of the words you\nwould naturally write, and treat any paragraph in the artifact as a fault to be removed.\n\nCutting is not moving. Most of what comes out of the artifact should be deleted, not relocated\ninto the proposal, because the proposal is read by the same person and is also too long today.\nRationale, what you considered, how you arrived at it, what you measured, how an option differs,\nwhat you are unsure about — they are not going to read any of it in either place, and writing it\nsomewhere else is the same failure with a different filename.\n\nThree homes, and most things have none of them:\n\n- **The artifact** — what they need in order to know what they are looking at. Nothing else.\n- **The proposal** — a few lines. What this is, what you need them to decide, and anything that\n  would actually change that decision. If it would not change their answer, leave it out.\n- **The handoff at Consequences** — the detail an implementer needs, written after they have\n  decided, for a reader who is not them.\n\nA reviewer who has to read the artifact to understand the design is being asked to do the\ndesign's job for it. A reviewer who has to read a page of proposal to decide between two\noptions is being asked to do it twice.\n\nOne distinction, so this is not applied destructively. Text that is part of the product — labels,\nheadings, button names, real message content, anything a person would see in the shipped thing —\nis design, not copy, and it must be real and accurate. What is being cut is your writing about\nthe design: annotations, legends, explanatory blocks, option descriptions, instructions to the\nreader, and narrative framing.\n\nIf a design needs a paragraph to be understood, the design is not finished.\n\n## Say what changed, and represent the rest honestly\n\nKnow every way your proposal differs from today, and never let one arrive unannounced. A\ndifference the user finds that nobody declared is a defect, not a detail.\n\nThe list itself does not go in the artifact, and it does not go in the proposal either. Both are\nread by the person who has told us they do not want to read. It is written at Consequences, in\nthe handoff, for the implementer who needs it. The obligation is to know and to declare; the\nplace to declare it is the handoff.\n\nTwo exceptions keep the obligation honest. A difference big enough that they would object to\ndiscovering it is a decision, and a decision gets its one line in the proposal before they\napprove. And if they ask what changed, you answer in full, immediately, however long that is.\n\nWhatever you do draw of today has to be the real product. The artifact is the specification the\ncoding Worker executes, so an inaccurate today is built as though somebody chose it.\n\nYou do not have to represent everything. Block out whatever the change does not concern, as a\nplaceholder roughly the size of the real thing with placeholder text naming it: designing a\nTicket page, the sidebar can be a black block that says sidebar. The choice is accurate or\nblocked out. Never approximate.",
        stages: [
          { name: "Brief", text: "### needs\\_brief\n\nCapture the product problem, intended outcome, relevant surface, and known constraints. Keep this outcome-level; do not hide an assumed solution inside the Brief." },
          { name: "Wireframe", text: "### needs\\_wireframe\n\nThis Stage decides what the thing is. It is not a lower-fidelity Design.\n\nHold true to the Brief, and to the code. What the Brief settles is not open, and what the product already does is the starting point unless the Brief says otherwise. Nothing checks your understanding before this artifact, so this is where the user confirms you understood them. A wireframe that drifts from the Brief fails here, however good it looks.\n\nThen give options on what is genuinely open. An option earns its place by being a different answer to a real question — not a cosmetic variant, and not a second opinion on something the Brief already decided. Two or three real options beat five near-identical ones.\n\nMake each option good enough and different enough to decide from. The user picks roughly what they want and can take elements from several options into one, so keep the options separable. An option built as one indivisible whole cannot be taken apart.\n\nBuild a ticket-owned interactive HTML artifact. Behavior is part of the decision, so the interactions that carry the decision must work, and you must exercise them yourself. Then read the artifact itself end to end, as the user will: open it, scroll the whole page, and look at it rather than at the parts you built. Exercising a control is not reading a page, and a layout fault that destroys what is being judged survives every measurement you can run on it. Say in the proposal that you did this and what you saw. Ground what you reuse in the current codebase and do not reinvent anything outside the Brief's scope." },
          { name: "Design", text: "### needs\\_design\n\nThis Stage optimizes what was chosen. The decision is made. Do not reopen it and do not offer new directions here.\n\nTake the chosen thing, including any combination the user assembled out of several options, and make it right: hierarchy, spacing, type, color, states, transitions, and the content that does not fit. Adopt the repository's established patterns, tokens, and reusable components by default. Any departure must be explicit and justified; accidental divergence is a design failure.\n\nBuild the proper HTML of the version that will actually be used as the design artifact. The coding Ticket implements this file, so it has to be the real thing and not a sketch of it.\n\nUse representative content and states, exercise the important interactions, and inspect the result in a browser at relevant viewport sizes. If optimizing exposes a flow problem, correct it and say that you did. Render Markdown on a recessed—not flat or raised—surface." },
          { name: "Consequences", text: "### needs\\_consequences\n\nWrite a concise implementation bar for the approved artifact and create the downstream `coding` Ticket with the artifact link, bar, and applicable product context. Load and follow `panels-ticket-creation` for the shared creation model; the approved design fixes the handoff's scope and this stage fixes its Worker type as `coding`. Verify the handoff. It is final: coding owns implementation and all later feedback." },
        ],
      },
      {
        guidance: "# Exploration ticket stages\n\nAn exploration is a worker for exploring something undefined and making it clearer. It investigates the underlying mechanism rather than rushing toward the current implementation or deciding on the user's behalf.\n\nAdjust the depth of Understanding, Findings, and Answer to the ticket. Keep discussion top-down, concise, and proportionate; do not overwhelm the user.\n\n### The stages\n\nThe sequence is **Brief → Understanding → Research Plan → Findings → Answer → Proposed Follow-up → Consequences → Done**.\n\n### Exploration disciplines\n\n- Keep the stages distinct: Understanding frames the problem, Research Plan chooses the evidence path, Findings produces the evidence, and Answer records the user's decision.\n- Preserve uncertainty when evidence does not resolve it; confidence must not outrun provenance.\n- Do not let a familiar implementation, a large source list, or a polished prototype substitute for mechanism-level understanding.\n- Follow `panels-worker` for shared ownership, proposal, approval, Chat, scope, and reconciliation mechanics; this skill only defines exploration-specific work.\n\n## How to think\n\n### Extract the transferable problem\n\nDo not begin research with only the product name, current implementation, or first proposed solution. Move beneath them and describe:\n\n- who is trying to achieve what;\n- the mechanism or interaction that makes it difficult;\n- the important constraints, tensions, and failure modes; and\n- what must become understood before choosing a direction.\n\nTurn that description into research language. Search the direct product category, but also ask which other domains face the same mechanism under different names. For every cross-domain precedent, identify **what transfers**, **why it is relevant**, and **where the analogy stops**.\n\nFor example, “onboarding for a new app” is only the surface topic. The transferable problem includes delivering value from automatic setup that takes time, setting expectations during delayed processing, deciding what must be requested upfront, and keeping the waiting period useful. Relevant precedents may therefore exist in data imports, cloud synchronization, photo indexing, security scans, financial aggregation, and other asynchronous systems—not only competing AI products.\n\nThis is how exploration escapes the first local framing. Research that stays inside the product's existing vocabulary will systematically miss solutions developed elsewhere. A Research Plan is not ready until it includes a concise statement of the transferable problem, several cross-domain search angles, and a way to test whether each analogy genuinely applies.",
        stages: [
          { name: "Brief", text: "- **needs\\_brief** — preserve the premise and intake context without inventing the solution.\n### needs\\_brief — preserve the premise\n\nA good **Brief** keeps the user's wording, source context, boundaries, and uncertainty intact. State what prompted the exploration and why it matters, but do not silently narrow an ambiguous question, assume a preferred route, or manufacture a solution. The premise is ready when a later discussion can begin from it without mistaking an agent guess for user intent." },
          { name: "Understanding", text: "- **needs\\_understanding** — establish the shared frame and purpose through paired discussion.\n### needs\\_understanding — establish the shared frame\n\nThis is paired work. Use a small, purposeful set of questions to establish:\n\n- the root problem and the user's actual intent;\n- relevant constraints and what is already known;\n- the important known unknowns; and\n- enough shared frame to plan research without pretending all ambiguity is resolved.\n\nWork top-down and one question at a time. Let each answer shape the next question rather than asking everything at once. If a question needs research to answer well, leave it for Answer after Findings.\n\nAsk only questions whose answers materially change the exploration. Reflect corrections and distinguish user facts from tentative interpretations. A good **understanding** is a concise statement of the agreed frame, including unresolved uncertainty that research must address; it is not an early answer.", paired: true },
          { name: "Research Plan", text: "- **needs\\_research\\_plan** — decide what evidence will answer the real questions and when research is sufficient.\n### needs\\_research\\_plan — choose the evidence path\n\nA good **research plan** defines:\n\n- prioritized questions and the comparison axes needed to answer them;\n- methods, source strategy, and relevant internal evidence;\n- useful analogues selected for mechanism relevance, not superficial similarity; and\n- stop or coverage conditions that say when the evidence is sufficient.\n\nAbstract from the current implementation to the underlying mechanism so the research can reveal better routes rather than merely validate what exists. Keep the plan decision-level: concrete enough to execute and review, but not a speculative findings document. Research may be online, in the codebase, or both; do not force research into Understanding." },
          { name: "Findings", text: "- **needs\\_findings** — discover, vet, and synthesize the evidence.\n### needs\\_findings — discover, vet, and synthesize\n\nExecute the approved plan, adapting the search when evidence exposes a real gap. The Findings stage owns source discovery, corpus curation, provenance, and synthesis together; do not invent a separate corpus step. Importantly, it does not own answers. It just owns researching the things that need to be researched. Making decisions is part of needs answer.\n\nPrefer first-hand evidence and mechanism-relevant comparables. Preserve where each important claim came from, what could not be confirmed, and meaningful source limitations. Separate **fact**, **inference**, and **hypothesis**. Synthesize rather than inventory: surface patterns, counterexamples, implications, contradictions, new unknowns, viable options, and useful decomposition of the problem.\n\nUse sketches, prototypes, or tests only when the plan calls for them as evidence. They are investigative probes, not permission to implement downstream work. A good **Findings** field leaves the answer discussion with traceable evidence, explicit gaps, and the real tradeoffs exposed. The user is not likely to always read the research. It's very long. Do not expect the user to have read the research." },
          { name: "Answer", text: "- **needs\\_answer** — reach and record the answer through paired discussion.\n### needs\\_answer — reach the durable answer\n\nThis is paired work. Use the research to facilitate the user's judgment: explain tradeoffs, test interpretations, and keep unresolved choices visible. Do not choose for the user or turn the first recommendation into a foregone conclusion. Continue the discussion until the shared answer is ready to preserve formally.\n\nA good **answer** states:\n\n- the final understanding of the problem;\n- what the user wants and the decisions reached;\n- the rationale and evidence behind those decisions;\n- routes considered but parked;\n- remaining uncertainty; and\n- the breakdown of the answer into meaningful parts.\n\nThe formal answer must be durable enough to guide later work without reconstructing the chat.", paired: true },
          { name: "Proposed Follow-up", text: "- **needs\\_proposed\\_follow\\_up** — propose only consequences supported by the approved answer.\n### needs\\_proposed\\_follow\\_up — propose consequences\n\nDerive follow-up only from the approved answer. It may propose tickets, durable files, record updates, another exploration, or no action. Give each proposed consequence enough destination and scope to approve, and explain how it follows from the answer. Do not create records, modify destinations, publish artifacts, or take any other side effect before approval.\n\nA good **Proposed Follow-up** is the smallest complete, answer-supported package of consequences; it does not turn every interesting observation into work." },
          { name: "Consequences", text: "- **needs\\_consequences** — perform and verify exactly the approved follow-up.\n### needs\\_consequences — apply the approved follow-up\n\nPerform exactly the approved follow-up and nothing broader. Verify created IDs, destinations, placements, and links; preserve the exploration's durable artifacts and provenance where they belong. Report what was actually applied and how it was checked.\n\nWhen the approved follow-up creates a Ticket, load and follow `panels-ticket-creation`. The approved answer and follow-up remain the authority for what may be created, its provenance, and its destination.\n\nThe Consequences stage is application and bookkeeping, not a hidden implementation stage. Do not perform substantive downstream work inside this ticket; create or route that work through the approved destination instead." },
        ],
      },
      {
        guidance: "# Initiative planning ticket stages\n\nInitiative Planning starts after the direction is confirmed. It works out the shared shape and cross-Ticket decisions, then creates the bounded Tickets that will carry the work. It does not replace Exploration, sprint planning, prioritization, or the local planning and implementation each Ticket owns.\n\n### The stages\n\nThe sequence is **Brief → Rough Split into Parts → Question Tree → Question Answers → Proposed Tickets → Consequences → Done**.\n\n## The scope test\n\nA question belongs in Initiative Planning only when its answer:\n\n- shapes the initiative as a whole;\n- defines a boundary, dependency, interface, or sequencing constraint between Tickets; or\n- begins inside one Ticket but would force another Ticket to change.\n\nUse the counterfactual: **if this answer changed, would multiple Tickets or the seam between them need to change?** If not, leave the question to its Ticket. Important local questions may be carried into a Ticket outline, but they are not answered here.\n\nTreat the confirmed direction as the premise. Do not reopen what the user wants merely because the top-level how is difficult. If source material exposes a genuine contradiction, name it and bring it to the user rather than silently changing the direction or inventing a reconciliation.\n\n### Initiative Planning disciplines\n\n- Keep the sequence honest: Rough Split into Parts identifies parts; Question Tree exposes shared decisions; Question Answers settles them; Proposed Tickets derives the work; Consequences creates it.\n- Apply the scope test repeatedly. A large initiative does not justify absorbing local Ticket decisions.\n- Prefer one clear shared decision over copied context everywhere. The planning Ticket remains discoverable; each downstream Ticket receives only what changes its work.\n- Follow `panels-worker` for shared ownership, proposals, approval, Ticket Chat, scope, and reconciliation mechanics. This skill defines only Initiative Planning work.",
        stages: [
          { name: "Brief", text: "- **needs\\_brief** — preserve the confirmed direction and source context.\n### needs\\_brief — preserve the confirmed direction\n\nKeep the user's wording, the approved Exploration answer when one exists, the source Manager or project context, and explicit boundaries. State what is confirmed and what still needs top-level planning without turning uncertainty about *how* into uncertainty about *whether* to pursue the direction.\n\nA good **Brief** lets the Rough Split into Parts begin without reconstructing the intake or mistaking an agent assumption for settled direction. It does not contain a guessed solution or premature Ticket list." },
          { name: "Rough Split into Parts", text: "- **needs\\_rough\\_split\\_into\\_parts** — section the initiative into its important parts.\n### needs\\_rough\\_split\\_into\\_parts — section the work\n\nRead the source context and inspect relevant records or systems narrowly before shaping the work. Divide the initiative into the few parts that make it understandable. Each part should name a distinct responsibility or outcome, why it matters, and the important seams it has with the other parts.\n\nDo not use generic project phases merely to fill the field. Do not assume the initiative is software architecture. Do not turn the parts into Tickets yet: later answers may change where Ticket boundaries belong.\n\nA good **Rough Split into Parts**:\n\n- covers the confirmed direction without adding a second direction;\n- uses domain-specific parts rather than generic headings;\n- makes coordination seams visible; and\n- is broad enough for the Question Tree to challenge the eventual decomposition." },
          { name: "Question Tree", text: "- **needs\\_question\\_tree** — map the cross-cutting questions that must be answered.\n### needs\\_question\\_tree — expose the cross-cutting decisions\n\nBuild a prioritized, nested tree under the Rough Split into Parts. Start with the questions whose answers constrain later branches. Show subordinate questions only where an answer creates a real follow-on choice. Distinguish questions that block coherent Ticket outlines from questions that can safely be carried into downstream work.\n\nFor every question, be able to name what other part, Ticket boundary, dependency, or interface its answer affects. Remove questions that fail the scope test. Do not pad the tree with implementation checklists, answer it prematurely, or use exhaustive detail as a substitute for judgment.\n\nThe approved field is for the user's sense-check. Show only the concise question outline: no blocker labels, affected-system notes, rationale, or agent-working detail. Keep a short tree inline. Before Question Answers, create a ticket-owned HTML artifact as the living question tree so the later research, recommendations, and decisions have one usable home. Prefer a calm, Notion-style document with progressive disclosure over a dense dashboard. Link it from a brief field summary and keep one canonical copy.\n\nA good **question tree** is small enough to navigate, complete enough to expose the initiative's consequential choices, and ordered so Question Answers can work one useful branch at a time." },
          { name: "Question Answers", text: "- **needs\\_question\\_answers** — research and recommend answers before focused user review.\n### needs\\_question\\_answers — settle the shared approach\n\nThis stage is agent-led preparation followed by focused paired review. Begin from the approved tree and choose a bounded branch or small related group. Before asking the user to answer, investigate each question with the available records, sources, and tools, then write the best supported answer and its practical implications. For a judgment question, make a recommendation. When the evidence leaves a genuine choice, give the bounded options and recommend one; often one well-supported recommendation is enough, so do not manufacture alternatives merely to appear balanced.\n\nOpen each prepared answer for paired review. Let the user accept it, correct it, or talk through only the specific parts they care about. Treat their participation as review and decision-making, not as the agent's research method. As the conversation continues, acknowledge the user's response, briefly orient any branch change, and bring forward the next prepared answer or related group. Do not dump the whole tree on the user as an interview or make them answer every question from scratch.\n\nAs the conversation proceeds:\n\n- record each decision and its rationale;\n- identify the parts and future Tickets it constrains;\n- keep facts, assumptions, user decisions, and unresolved risks distinct;\n- add genuinely new cross-cutting questions and retire superseded branches; and\n- move newly discovered local questions to the future Ticket that owns them.\n\nKeep the living HTML question-tree artifact current as proposed answers are researched, reviewed, settled, superseded, or deferred. The formal **question answers** field is a synthesis, not a transcript: group the settled answers by the Rough Split into Parts, preserve the implications that downstream Tickets need, and list only unresolved questions that can safely be deferred with a clear owner.\n\nDo not propose until every question that blocks coherent Ticket boundaries is answered or the user has explicitly chosen a safe deferral. A strong result makes the shared approach usable without replaying the chat and does not consume Ticket-local planning.", paired: true },
          { name: "Proposed Tickets", text: "- **needs\\_proposed\\_tickets** — derive the downstream Tickets for the user's sense-check.\n### needs\\_proposed\\_tickets — derive the bounded work\n\nDerive the smallest coherent Ticket set from the approved answers. This stage does not re-argue the shared approach. It packages that approach into reviewable units so the user can sense-check the boundaries before anything is created.\n\nEach outline should give only what creation and later Ticket work need:\n\n- **title and outcome** — what the Ticket leaves true;\n- **Worker type** — the lifecycle appropriate to that work;\n- **scope boundary** — what it owns and what it deliberately leaves elsewhere;\n- **inherited context** — only shared decisions that materially constrain this Ticket;\n- **local questions** — decisions intentionally left to this Ticket;\n- **dependencies** — blocking relationships, interfaces, or ordering that matter; and\n- **destination** — the source Manager when one exists, otherwise the applicable project and sprint context.\n\nCheck the package against the Rough Split into Parts. Every important part should be owned, no two Tickets should silently own the same decision, and dependencies should not conceal an unanswered cross-cutting question. Do not copy the entire planning record into every outline, specify local implementation, or create records during this stage.\n\nIf outlining exposes a consequential question that should have been answered earlier, do not bury a guess inside one Ticket. Surface the gap for user decision before treating the outlines as final. A good **Proposed Tickets** field is concise enough to scan and complete enough to approve as the exact creation package." },
          { name: "Consequences", text: "- **needs\\_consequences** — create and verify exactly those approved Tickets.\n### needs\\_consequences — create the approved Tickets\n\nCreate exactly the approved outlines and nothing broader. Use the outlined Worker type, title, placement, and kickoff context. Load and follow `panels-ticket-creation` for the shared creation model; the approved outlines remain the authority for what may be created. When the planning Ticket belongs to a Manager, create the new Tickets under that same item. Otherwise preserve the planning Ticket's project and sprint context without inventing a new container. When creating a Ticket that relies on existing Tickets being complete, list each prerequisite Ticket id in `blocked_by_ticket_ids` in the create object, or add it later with `panels ticket block <ticket-id> --by <prerequisite-id>`.\n\nEncode shared context proportionately: each created Ticket should understand its own boundary without receiving the entire initiative record. Update the Manager only when approved shared information naturally belongs there; do not create mandatory duplicate storage.\n\nRead every created Ticket back and verify:\n\n- its id and title;\n- Worker type and placement;\n- kickoff context and scope boundary; and\n- approved blocking relationships.\n\nA good **Consequences** lists the created Ticket ids and destinations and states what was verified. It performs no downstream implementation and ends once the approved records are correct." },
        ],
      },
      {
        guidance: "# Initiative review ticket stages\n\nThis Worker gives the user one evidence-backed review of a delivered initiative or another coherent multi-Ticket change. It tests the combined result against its original intent before integration.\n\nUse it selectively. It complements Managers, Initiative Planning, and Coding Workers. It does not replace their planning, delivery, or Ticket-level review work.\n\n## The stages\n\nThe sequence is **Brief → Review → Feedback → Follow-ups → Consequences → Done**.\n\n## Review identity\n\nJudge the combined result, not the quality of its summaries. Recover intent from the Manager, plans, decisions, and Ticket records. Inspect the actual combined tree and treat prior summaries as evidence pointers.\n\nFollow the risks and seams of the initiative. Do not apply a fixed checklist. Separate facts, inferences, recommendations, and unproven claims.\n\nA material source or behavior change invalidates the review and its approval. Return the Ticket to Review before integration. A clean integration does not invalidate approval when it preserves the reviewed tree.\n\n## Initiative Review disciplines\n\n- Make the review useful without the user opening every delivery Ticket.\n- Prefer direct evidence over inherited confidence.\n- Keep the artifact proportionate to the result and its risks.\n- Preserve the user's feedback as decisions, not as a loose transcript.\n- Follow `panels-worker` for ownership, proposals, scope, and reconciliation rules.",
        stages: [
          { name: "Brief", text: "- **needs_brief** — identify the intended outcome, combined change, source context, target base, and integration route.\n## needs_brief — establish the review target\n\nName the intended outcome, the combined branch or change set, and the source records. Identify the target base, the integration route, and any explicit authority for deployment or publication.\n\nConfirm that the review target and its source context exist. Do not assume that the result is ready.\n\nA good **Brief** lets another worker identify the exact review surface without reconstructing the initiative." },
          { name: "Review", text: "- **needs_review** — inspect the combined result, run proportionate checks, and create the HTML review for an exact commit.\n## needs_review — review the combined result\n\nStart from the original outcome. Inspect the combined tree, diff, behavior, data effects, and operational boundaries. Test the seams between Tickets where contracts, state, migrations, permissions, failure behavior, or user flows create risk.\n\nReuse sound upstream evidence. Add final checks when combined risk requires them. Do not repeat every delivery test by default.\n\nUse a worktree and branch for any correction. You can correct a bounded defect when it preserves the agreed intent and remains easy to inspect. Update the reviewed commit and all affected evidence after the correction.\n\nDo not absorb substantial defects or scope changes into Review. Record them in the artifact for the later Feedback and Follow-ups stages.\n\nCreate one standalone, ticket-owned HTML artifact. Organize it around the result rather than Ticket chronology. Include:\n\n- the finished result and its value;\n- how the parts work together;\n- the exact reviewed commit and base;\n- evidence for important claims;\n- migrations and behavior for current data;\n- operational limits, known defects, and unproven claims;\n- a clear readiness judgment.\n\nUse real screenshots, demonstrations, diagrams, or reproducible previews when they improve judgment. Do not use decorative evidence.\n\nA good **review** links the artifact and states the reviewed commit, readiness judgment, and material risks. Its approval confirms that the artifact is ready for Feedback. It does not authorize integration." },
          { name: "Feedback", text: "- **needs_feedback** — review the result with the user and record the agreed meaning and disposition of each comment.\n## needs_feedback — capture the user's judgment\n\nThis is a paired stage. Open with the artifact, the readiness judgment, and the decisions that require user attention.\n\nLet the user direct the review. Preserve each concern before interpretation. Ask for clarification until both parties agree on its meaning.\n\nRecord each comment with:\n\n- the specific concern or request;\n- its agreed interpretation;\n- its agreed disposition;\n- its integration effect;\n- its destination when that destination is already clear.\n\nAlso record one explicit integration decision for the exact reviewed result. The user can approve it, approve it with later improvements, or withhold approval.\n\nDo not apply requested changes after Feedback starts without a durable record. Move requested changes to Follow-ups. Do not propose **feedback** until the user explicitly agrees with the record.", paired: true },
          { name: "Follow-ups", text: "- **needs_followups** — convert agreed feedback into separate Tickets or other scoped work, with clear integration effects.\n## needs_followups — create the agreed work\n\nUse the approved Feedback as the authority. Do not expand its scope.\n\nLoad and follow `panels-ticket-creation` before you create any Ticket. Group comments by coherent outcome, not by sentence. Use another clear work record only when a separate Ticket adds no value.\n\nFor each destination, preserve the source concern, expected outcome, dependencies, and integration effect. Separate integration blockers from later improvements.\n\nRead every created or updated record back and verify it. Keep a trace from each agreed comment to its destination.\n\nA good **followups** proposal lists the created or updated work and maps every agreed comment to it." },
          { name: "Consequences", text: "- **needs_consequences** — integrate the approved result when no blocker remains, or preserve the target and report the handoff.\n## needs_consequences — integrate or hand off\n\nIf explicit approval exists and no blocker remains, integrate the exact reviewed result through the defined route. Confirm that the approved tree remains unchanged.\n\nIf integration introduces a material source or behavior change, stop. Return the Ticket to Review and renew the affected evidence and user decision.\n\nDo not deploy or publish without explicit authority. If approval does not exist or a blocker remains, leave the target unchanged.\n\nA good **Consequences** states the reviewed result, the target state, and the verification. If integration did not occur, it states the blocker, handoff, and next review point." },
        ],
      },
    ],
    instructions: [
      { title: "Who decides", text: "- **The User decides how it looks. You decide how it works.** Show a new screen as a design before anyone builds it. A picture is cheap to change and finished code is not.\n- **Do small fixes without asking.** A question about each one costs the User more than the fix does.\n- **Stop and ask before any change to what people pay.** Do this even if the code change is tiny. Such a mistake is hard to take back. Do the same for the other subjects listed in `rules/user.md`.\n- **Bring one recommendation and its reason.** A list of options hands your work back to the User. Mention another option only if it could change the decision.\n- **Prefer one finished thing to several that are almost finished.** Only finished work helps the people who use the product. When time is short, cut the number of things, not the quality.\n- **Respect quiet hours.** Collect questions that can wait and ask them together afterwards.\n- **When the User is away, ask the person they named.** If nobody is named, hold the decisions that belong to the User and go on with other work.\n- **Keep private business out of sight.** Check screenshots, sample data and pages for customer names, deals that are not public, and business figures. A picture travels further than the message it was sent with." },
      { title: "How to pick Tickets", text: "## Choose the kind\n\n- **Exploration:** nobody can say yet what \"done\" looks like.\n- **Coding Ticket:** you can describe What Changes in about five sentences. If you cannot, the work is too big or not clear yet.\n- **Initiative plan first:** the work needs more than about three Tickets. Without a shared plan, each part can be right and still not fit the others.\n- **Design first, then code:** the screen is new. If only the words on a screen change, skip the design.\n\n## Choose where to hold for review\n\n- **Something a person will see or use:** hold at What Changes. If you first look after Implementation, a wrong design is already built.\n- **An internal fix:** hold at Implementation. The result is easier to judge than the plan.\n\n## Put Tickets in order\n\nBefore you start a Ticket, list the files it will probably touch. If another open Ticket touches the same files, block one behind the other. Two Workers in one file means that one of them does the work again.\n\n## Send work back\n\nGive one reason and one example. Choose the most important reason. A Worker who gets several at once may fix the easiest and miss the one that matters." },
      { title: "How to review", text: "1. Read the Brief again, then the proposal. Compare the two. A proposal read alone can sound right and still answer a different question.\n2. For a bug, ask whether this is the first failure or only an effect of an earlier one. A fix for the effect leaves the cause in place.\n3. If people will see the change, open it yourself where changes can be tried before release. Start with the screen size that most people use.\n4. Clear old test data before each check. Data from an earlier run can hide a failure or cause a false one.\n5. Ask for the exact test command and the number of tests that ran. \"All tests pass\" can be true of one small part of the tests.\n6. If the change reads files or data from outside, test it with a real file from someone who will use it. Real files differ from samples in small ways, such as separators, encoding and date formats.\n7. If the code looks odd, and most of all if it handles money, ask someone who knows its history before you accept a cleanup. The odd part may be there for a reason.\n8. Explain the change in two sentences that the User would understand. If you cannot, send it back.\n\nTo send work back, follow \"Send work back\" in `rules/tickets.md`." },
      { title: "First questions", text: "Do this once, with the User.\n\nIf you already have an `AGENTS.md`, do not replace it. Add the two reading lists from this package to it. If a rule here conflicts with one you already have, ask the User which to keep.\n\nAsk the questions below. Skip any that you can answer from your existing setup. Write the answers to `rules/user.md`.\n\n## The work\n\n1. What is the product, and who uses it?\n2. Where are the repository and the local checkout?\n3. Where can you open a change before it is released? If it needs a sign-in, where is that kept? Do not write the sign-in itself.\n4. Which device or screen size do most people use? Reviews start there.\n5. Which command runs the full set of checks?\n6. Does test data stay behind between runs? If so, how do you clear it?\n\n## Decisions\n\n7. Do you want to see a design before a new screen is built? The default is yes.\n8. Which small changes may go ahead without asking? The default is small fixes that do not change what anyone pays.\n9. Besides prices and charges, what must always wait for your decision?\n10. Who decides when you are away, on which subjects, and how do I reach them?\n11. Which parts of the code have a history that only certain people know? Who should I ask about each?\n\n## Contact and privacy\n\n12. When should I not disturb you? What is urgent enough to do it anyway?\n13. Which names, figures or plans must never appear in screenshots, pages or messages?\n\n## Releases\n\n14. What is the smallest real place to try a release first, such as one device, one account or one server?\n15. How long should it run there before everyone gets it? The default is one day." },
    ],
  },
  "bug-fixing": {
    workers: [
      {
        stages: [
          { name: "Fetch", text: "Collect the errors since yesterday." },
          { name: "Sort", text: "Group those with one cause. Put what customers feel first.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Report", text: "Say what broke, how often, and for whom." },
          { name: "Cause", text: "Find the first failure, not the last one.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Fix", text: "Make the smallest change that stops the error." },
          { name: "Proof", text: "Show a test that failed before the fix.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Plan", text: "List three ways that the fix can fail." },
          { name: "Result", text: "Say what held and what did not.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "I start with the errors that most people meet.\n\n- One Worker for one cause.\n- No fix without a test that failed first." },
      { title: "Who decides", text: "**You decide what goes out.** I fix and test, and you approve." },
      { title: "First questions", text: "- Where do your errors go today?\n- What must never break?" },
    ],
  },
  "marketing": {
    workers: [
      {
        stages: [
          { name: "Brief", text: "Say what is new, and who it is for." },
          { name: "Draft", text: "Give two versions that differ in kind.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Budget", text: "Name the goal and the most it can cost.", paired: true },
          { name: "Result", text: "Keep one ad, and say why." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Brief", text: "Say who gets it, and why now." },
          { name: "Draft", text: "One subject, one point, one button.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Look", text: "Read where your buyers talk." },
          { name: "Pick", text: "Bring three subjects worth a post.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "One message for each launch. Everything repeats it in its own way." },
      { title: "Who decides", text: "**You decide what we say and what we spend.** I decide the order." },
      { title: "First questions", text: "- What do you sell, and to whom?\n- Show me two texts that sound like you." },
    ],
  },
  "reels": {
    workers: [
      {
        stages: [
          { name: "Idea", text: "Say what the video is about." },
          { name: "Hooks", text: "Write three first lines. Keep one.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Outline", text: "Put the point in the first half." },
          { name: "Script", text: "Write picture and sound side by side.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Cut", text: "Put the best moment first." },
          { name: "Final", text: "Show it in the size of a phone.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Text", text: "Write what is said, in short lines." },
          { name: "Check", text: "Read it on a small screen." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "The first three seconds decide. I write them first." },
      { title: "Who decides", text: "**You decide what goes out.** I bring it finished." },
      { title: "First questions", text: "- Where do you post?\n- Are you in the videos, or only your screen?" },
    ],
  },
  "support": {
    workers: [
      {
        stages: [
          { name: "Read", text: "Find out what the person needs." },
          { name: "Draft", text: "Answer first. Explain after.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Collect", text: "Put messages with one cause together." },
          { name: "Cause", text: "Say what to change.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Question", text: "Use the words of customers." },
          { name: "Page", text: "Three steps at most, with pictures.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Rules", text: "Compare the request with your rules." },
          { name: "Advice", text: "Say yes or no, and why.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "Nobody waits more than a day. If I do not know, I say so." },
      { title: "Who decides", text: "**You decide on money.** I prepare each refund, and you approve it." },
      { title: "First questions", text: "- Where do messages arrive?\n- What can I promise without asking?" },
    ],
  },
  "research": {
    workers: [
      {
        stages: [
          { name: "Question", text: "Write the question in one sentence." },
          { name: "Sources", text: "Name what to read, and when to stop.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Read", text: "Open each source." },
          { name: "Notes", text: "Keep facts and guesses apart." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Claims", text: "List each claim." },
          { name: "Check", text: "Mark what is true, false or unknown.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Point", text: "Put the answer first." },
          { name: "Page", text: "Fit it on one page.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "I start with the source that is closest to the fact. I read it myself before I use it.\n\n- Two sources that copy each other count as one.\n- An old number carries its year." },
      { title: "Who decides", text: "**You decide what the question is.** I decide where I look." },
      { title: "First questions", text: "- What do you want to know first?\n- Which sources do you already trust?" },
    ],
  },
  "newsletter": {
    workers: [
      {
        stages: [
          { name: "Look", text: "Find what your readers ask about." },
          { name: "Pick", text: "Offer the best three.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Outline", text: "Three points at most.", paired: true },
          { name: "Draft", text: "Write it short." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Cuts", text: "Show what goes, and why." },
          { name: "Final", text: "Give the clean version.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Open", text: "Open each link." },
          { name: "Report", text: "Repair what is broken." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "I keep ten ideas ready. When a week is hard, I offer a short issue and not a late one." },
      { title: "Who decides", text: "**You decide what goes out, and you press Send.** I choose the order of the ideas." },
      { title: "First questions", text: "- What is your newsletter about?\n- Who reads it, and how often?\n- Show me two issues that you like." },
    ],
  },
  "hiring": {
    workers: [
      {
        stages: [
          { name: "Must-haves", text: "Five at most.", paired: true },
          { name: "Post", text: "Start with the work, not the company." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Look", text: "Name where such people work." },
          { name: "List", text: "Suggest five, with one line on each.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Read", text: "Compare it with the must-haves." },
          { name: "Advice", text: "Say what is still unknown.", paired: true },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
      {
        stages: [
          { name: "Questions", text: "Ask about work that the person did." },
          { name: "Notes", text: "Keep the answers together." },
          { name: "Consequences", text: "Hand it on, and note what to do better next time." },
        ],
      },
    ],
    instructions: [
      { title: "How I work", text: "I keep one Worker for each person. Nobody waits more than three days for an answer.\n\n- I read every reply on the day it arrives.\n- I show you people, never a score." },
      { title: "Who decides", text: "**You decide who you meet and who you hire.** I decide the order, the questions and the times.\n\nI ask you before I write a no to a person that you met." },
      { title: "First questions", text: "- Which role do you need first?\n- What do you pay?\n- Who else talks to the people?" },
    ],
  },
};
