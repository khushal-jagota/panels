<script lang="ts">
  import { PAIRED, WORKER_STATUS_LABEL } from "../../../../../server/tickets/logic/status_presentation";
  import { onDestroy, untrack, type Snippet } from "svelte";
  import type { InlineEditDraft } from "../../../lib/inlineEditDraft";
  import { renderMarkdownToElement, serializeMarkdownDomToSource } from "../../../lib/markdownPipeline";
  import { EVERY_STAGE } from "../../../lib/settings/workflowEdits";
  import type { WorkflowSaves } from "../../../lib/settings/workflowSaves.svelte";
  import type { StageOwnershipMode, WorkerTypeRecordStage } from "../../../lib/types";
  import ChoiceMenu from "../../ChoiceMenu.svelte";
  import InlineEdit from "../../InlineEdit.svelte";
  import PageActionsMenu from "../../pageHeader/PageActionsMenu.svelte";
  import ReviewerPopover from "../../ReviewerPopover.svelte";
  import { holderFromValue, reviewWaiting } from "../../../lib/ceilingHolder";
  import type { StageReviewerSetting } from "../../../../../server/shared/agentReviewer";
  import { after_fail_words, type AfterFail } from "../../../../../server/shared/workflow";
  import NotSaved from "./NotSaved.svelte";
  import StageParts from "./StageParts.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* The open stage: its name, who owns it, its guidance and its review questions. `stage` is
     absent for the text that every stage gets. */
  let { saves, stage, guidance, startAgent, isNew = false, sideways = false, earlier, later, proposal, onTypeName, onNamed, onMove, onRemove }: {
    saves: WorkflowSaves;
    stage?: WorkerTypeRecordStage;
    guidance: string;
    /** The agent that a new choice of Reviewer starts with. */
    startAgent: string;
    /** It has no name yet, and it is not saved. */
    isNew?: boolean;
    /** The path runs from left to right, so the menu says earlier and later. */
    sideways?: boolean;
    /** The stage that it goes in front of when it moves. Absent when it cannot move there. */
    earlier?: string;
    later?: string;
    /** What the stage hands over, under its questions. */
    proposal?: Snippet;
    onTypeName: (name: string | null) => void;
    /** A new stage got its name, or null when the person left it without one. */
    onNamed: (name: string | null) => void;
    onMove: (before: string) => void;
    onRemove: () => void;
  } = $props();

  const id = untrack(() => stage?.id ?? EVERY_STAGE);
  const isGone = $derived(saves.isGone(id));
  const canChange = $derived(stage !== undefined && !stage.is_terminal && !isGone);
  const draft: InlineEditDraft = { value: null, error: null, saving: false };
  const OWNERS: readonly { value: StageOwnershipMode; label: string }[] = [{ value: "worker", label: WORKER_STATUS_LABEL }, { value: "user", label: PAIRED }];

  function saveGuidance(value: string, from: string): void {
    // The editor writes Markdown in its own style. Words that nobody changed stay as they are.
    if (value === from || value === serializeMarkdownDomToSource(renderMarkdownToElement(from))) return;
    saves.type({ kind: "text", stage: id, value }, from);
  }

  /* ---------- Name ---------- */
  let name = $state(untrack(() => stage?.label ?? ""));
  let from = untrack(() => name);
  let naming = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  $effect(() => {
    const label = stage?.label ?? "";
    if (!naming && !isNew) name = label;
  });

  function startName(): void {
    // The window got the focus back, and the person still types the same name.
    if (naming) return;
    from = stage?.label ?? "";
    naming = true;
  }
  function typeName(): void { onTypeName(name); }

  function leaveName(event: FocusEvent): void {
    // The window lost the focus, and the person is still in the field.
    if (document.activeElement === input) return;
    const next = name.trim();
    naming = false;
    onTypeName(null);
    if (isNew) {
      const stays = event.relatedTarget instanceof Node && input?.closest("[data-open-stage]")?.contains(event.relatedTarget);
      if (next || stays) name = next || "New stage";
      onNamed(next || (stays ? "New stage" : null));
      return;
    }
    name = next || from;
    if (name !== from) saves.type({ kind: "name", stage: id, value: name }, from);
  }

  function nameKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); input?.blur(); }
    if (event.key === "Escape") { event.preventDefault(); name = isNew ? "" : from; input?.blur(); }
  }

  function leave(event: FocusEvent & { currentTarget: HTMLElement }): void {
    // The window lost the focus, and the person still types here.
    if (!event.currentTarget.contains(document.activeElement)) saves.stopTyping();
  }

  /* The field can go before it loses the focus, for example when the person goes back. */
  onDestroy(() => {
    if (naming && isNew && name.trim()) onNamed(name.trim());
    if (naming && !isNew && name.trim() && name.trim() !== from) saves.type({ kind: "name", stage: id, value: name.trim() }, from);
    queueMicrotask(() => {
      if (draft.value !== null) saveGuidance(draft.value, draft.replaced ?? guidance);
      saves.stopTyping();
    });
  });

  /* A type does not know the Manager of its Tickets, so it says supervisor. */
  const REVIEWERS = [{ value: "none", label: "No review" }, { value: "owner", label: "You" }, { value: "supervisor", label: "Manager", detail: "The Manager of the task, or The Boss" }];
  const OPEN = "open";
  const reviewerWords = (value: string) => value === OPEN ? "Chosen for each task" : value === "supervisor" ? "Manager review" : reviewWaiting(value === "none" ? null : holderFromValue(value));

  /* Only an agent writes stages of its own, so the menu keeps the ones that the page opened with. */
  const written = untrack(() => typeof stage?.after_fail === "object" ? stage.after_fail : undefined);
  const AFTER_FAIL: Record<string, AfterFail | undefined> = { tell: undefined, repair: "repair", ...(written && { own: written }) };
  const afterFails = Object.entries(AFTER_FAIL).map(([value, set]) => ({ value, label: after_fail_words(set) }));

  const nameEdit = $derived(saves.editOf("name", id));
  const addEdit = $derived(saves.editOf("add", id));
  const headEdit = $derived(addEdit?.state === "failed" ? addEdit : nameEdit);
</script>

{#snippet nameField()}
  {#if !stage}
    <h2 class="stage-name">Across the workflow</h2>
  {:else}
    <input class="stage-name" type="text" placeholder="Stage name" aria-label="Stage name" autocomplete="off" readonly={isGone} bind:value={name} bind:this={input}
      onfocus={startName} oninput={typeName} onblur={leaveName} onkeydown={nameKey} />
  {/if}
{/snippet}
{#snippet aside()}
  {#if stage}
    {#if stage.ownership_mode === "command"}<span class="stage-command-owner">Command</span>
    {:else if canChange}
      <ChoiceMenu label="Stage ownership" variant="ghost" caret={false} options={OWNERS} value={stage.ownership_mode === "worker" ? "worker" : "user"} onchange={(value) => saves.own(id, value)} />
    {/if}
    {#if !stage.is_terminal && stage.id !== "needs_brief"}
      <PageActionsMenu label="Move or remove this stage" groups={[[
        { id: "earlier", label: sideways ? "Move earlier" : "Move up", disabled: !earlier || isGone, run: () => { if (earlier) onMove(earlier); } },
        { id: "later", label: sideways ? "Move later" : "Move down", disabled: !later || isGone, run: () => { if (later) onMove(later); } },
        { id: "remove", label: "Remove", destructive: true, run: onRemove }
      ]]} />
    {/if}
  {/if}
{/snippet}
{#snippet problem()}{#if stage}<NotSaved {saves} edit={headEdit} note={saves.notes.get(id)} head />{/if}{/snippet}
{#snippet text()}
  <InlineEdit value={guidance} markdown multiline ariaLabel="Guidance" {draft}
    placeholder={stage ? "What must this stage produce?" : "Instructions that apply to every stage"}
    onSave={async (raw, replaced) => saveGuidance(raw, replaced)} />
{/snippet}
{#snippet textProblem()}<NotSaved {saves} edit={saves.editOf("text", id)} />{/snippet}
{#snippet reviewer()}
  <div class="stage-reviewer">
    <ReviewerPopover stage={id} stageLabel={stage?.label ?? ""} saved={stage?.reviewer ?? OPEN} options={REVIEWERS} {startAgent} says={reviewerWords} start
      clear={{ value: OPEN, label: "Choose for each task" }}
      save={async (value) => saves.review(id, value === OPEN ? undefined : value as StageReviewerSetting)} />
  </div>
{/snippet}
{#snippet afterFail()}
  <div class="stage-after-fail">
    <ChoiceMenu label="After a fail" variant="ghost" wide options={afterFails} value={stage?.after_fail === undefined ? "tell" : stage.after_fail === "repair" ? "repair" : "own"} onchange={(value) => saves.afterFail(id, AFTER_FAIL[value])} />
  </div>
{/snippet}
{#snippet questions()}
  <StageQuestions questions={stage?.review_questions ?? []} onSave={(value, replaced) => saves.type({ kind: "questions", stage: id, value }, replaced)} />
  <NotSaved {saves} edit={saves.editOf("questions", id)} />
{/snippet}

<div data-open-stage={id} onfocusin={() => { saves.typing = id; }} onfocusout={leave}>
  <StageParts {nameField} {aside} {problem} ended={stage?.is_terminal} command={stage?.command} afterFail={canChange ? afterFail : undefined} guidance={text} guidanceProblem={textProblem} reviewer={canChange ? reviewer : undefined} questions={stage ? questions : undefined} last={stage ? proposal : undefined} />
</div>

<style>
  .stage-name::placeholder { color:var(--tone-faint-words); font-weight:400; }
  h2.stage-name { display:flex; align-items:center; }
  @media (hover:hover) { input.stage-name:hover:not(:focus, :read-only) { background:var(--state-step); } }
  input.stage-name:focus { background:var(--stage-ground); outline:0; box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); caret-color:var(--accent-bright); }
  .stage-reviewer { display:flex; }
  .stage-reviewer :global(.reviewer-key) { min-height:52px; width:100%; padding:0 var(--page-card-pad); border:0; border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-primary); font:inherit; font-size:var(--type-body); }
  .stage-reviewer :global(.reviewer-key:is(:hover, .is-open)) { background:var(--state-step); }
  .stage-after-fail :global(.choice) { min-height:52px; width:100%; padding:0 var(--page-card-pad); border:0; border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-primary); font-size:var(--type-body); }
  .stage-after-fail :global(.choice:is(:hover, [aria-expanded="true"])) { background:var(--state-step); }
  .stage-command-owner { flex:none; padding:0 var(--button-pad-x); color:var(--tone-tertiary); font-size:var(--type-button); }
</style>
