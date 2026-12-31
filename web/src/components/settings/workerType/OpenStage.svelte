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
  import { back_at_version, type WorkerTypeLearning } from "../../../../../server/shared/workflow";
  import { goBack, setLock, useLearned, versionLabel, versionReason } from "../../../lib/settings/stageLearning";
  import { PlannerFetchError } from "../../../lib/api";
  import { saveFailureText } from "../../../lib/settings/saveFailure";
  import Button from "../../Button.svelte";
  import LearnedText from "./LearnedText.svelte";
  import LockButton from "./LockButton.svelte";
  import NotSaved from "./NotSaved.svelte";
  import StageParts from "./StageParts.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* The open stage: its name, who owns it, its guidance and its review questions. `stage` is
     absent for the text that every stage gets. */
  let { saves, stage, guidance, learning, learns = false, startAgent, isNew = false, sideways = false, earlier, later, proposal, onTypeName, onNamed, onMove, onRemove }: {
    saves: WorkflowSaves;
    stage?: WorkerTypeRecordStage;
    guidance: string;
    learning?: WorkerTypeLearning;
    /** The memory is on, so the User can lock a text. */
    learns?: boolean;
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

  /* ---------- What the memory learned ---------- */
  const learned = $derived(stage?.learned ?? "");
  const known = $derived(canChange && !isNew ? learning?.stages[id] : undefined);
  const hasLocks = $derived(known !== undefined && (learns || known.guidance_locked || known.locked_questions.length > 0));
  const versions = $derived(known?.versions ?? []);
  const PRESENT = "present";
  let version = $state(PRESENT);
  const older = $derived(versions.find((item) => String(item.version) === version));
  const versionChoices = $derived(versions.map((item, index) => ({ value: index === 0 ? PRESENT : String(item.version), label: versionLabel(item), note: versionReason(item) })));
  const waiting = $derived(known?.waiting ?? null);
  const questionsLeftOut = $derived((stage?.review_questions ?? []).filter((one) => waiting && !waiting.review_questions.includes(one) && !known?.locked_questions.includes(one)));
  const learnedDraft: InlineEditDraft = { value: null, error: null, saving: false };
  let learningError = $state<string | null>(null);
  let using = $state(false);
  function saveLearned(value: string, from: string): void {
    if (value === from || value === serializeMarkdownDomToSource(renderMarkdownToElement(from))) return;
    saves.type({ kind: "learned", stage: id, value }, from);
  }
  async function lock(locked: boolean, question?: string): Promise<void> {
    learningError = null;
    try { await setLock(saves.saved.worker_type, { stage: id, locked, ...(question && { question }) }); }
    catch (error) { learningError = saveFailureText(error, "Could not change the lock."); }
  }
  async function useText(): Promise<void> {
    using = true;
    learningError = null;
    try { await useLearned(saves.saved.worker_type, Object.fromEntries(waitingStages.map(one => [one.id, learning!.stages[one.id]!.waiting!]))); }
    catch (error) { learningError = error instanceof PlannerFetchError && error.code === "revision_conflict" ? "Not used. Your staff wrote a newer text. It is here now." : saveFailureText(error, "Could not use the new text."); }
    finally { using = false; }
  }
  async function goBackTo(to: number): Promise<void> {
    using = true;
    learningError = null;
    try { await goBack(saves.saved.worker_type, { stage: id, version: to }); version = PRESENT; }
    catch (error) { learningError = saveFailureText(error, "Could not go back to this version."); }
    finally { using = false; }
  }
  const waitsForYes = (one: WorkerTypeRecordStage) => { const item = learning?.stages[one.id]; return !!item?.waiting && !item.guidance_locked; };
  /** One yes counts for each stage that waits for its first text. A later text has its own yes. */
  const waitingStages = $derived(!stage || !waitsForYes(stage) ? [] : learned ? [stage] : saves.saved.stages.filter(one => !one.learned && waitsForYes(one)));

  /** Why the text is there, and what the person can do. */
  const waitingNote = $derived.by(() => {
    if (!waiting) return "";
    if (known?.guidance_locked) return `The text above is locked, so this newer text waits. To use it, unlock the text above. Why this text: ${waiting.reason}`;
    if (learned) {
      const back = back_at_version(versions);
      return `${back === null ? "This newer text waits" : `You went back to version ${back}, so this newer text waits`}. If you use it, it takes the place of the text above, and later changes come by themselves again. If not, do nothing. Why ${back === null ? "it waits" : "this text"}: ${waiting.reason}`;
    }
    return `Your staff learned this text. If you use it, it takes the place of the text above${waitingStages.length > 1 ? `, in ${waitingStages.length} stages of this task type` : ""}. Later changes then come by themselves. Why this text: ${waiting.reason}`;
  });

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
      if (learnedDraft.value !== null) saveLearned(learnedDraft.value, learnedDraft.replaced ?? learned);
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
{#snippet instructions()}
  <InlineEdit value={guidance} markdown multiline ariaLabel={learned ? "Hard facts" : "Guidance"} {draft}
    placeholder={learned ? "What must this stage know about the system?" : stage ? "What must this stage produce?" : "Instructions that apply to every stage"}
    onSave={async (raw, replaced) => saveGuidance(raw, replaced)} />
{/snippet}
{#snippet text()}
  {#if learned}
    <InlineEdit value={learned} markdown multiline ariaLabel="Guidance" draft={learnedDraft} placeholder="What do you count as good?" onSave={async (raw, replaced) => saveLearned(raw, replaced)} />
  {:else}{@render instructions()}{/if}
{/snippet}
{#snippet facts()}
  <div class="stage-facts worker-type-text">{@render instructions()}</div>
  <NotSaved {saves} edit={saves.editOf("text", id)} />
{/snippet}
{#snippet textAside()}
  {#if versions.length > 1}<ChoiceMenu label="Version" variant="ghost" options={versionChoices} value={version} onchange={(value) => { version = value; }} />{/if}
  {#if hasLocks && known}<LockButton locked={known.guidance_locked} what="the guidance" onchange={(next) => void lock(next)} />{/if}
{/snippet}
{#snippet useAction()}<Button variant="primary" disabled={using} onclick={() => void useText()}>Use it</Button>{/snippet}
{#snippet backAction()}<Button disabled={using} onclick={() => void goBackTo(older!.version)}>Go back to this version</Button>{/snippet}
{#snippet textProblem()}
  <NotSaved {saves} edit={saves.editOf(learned ? "learned" : "text", id)} />
  {#if learningError}<p class="learning-error" role="alert">{learningError}</p>{/if}
  {#if older}
    <LearnedText note={`${versionLabel(older)}. ${versionReason(older)}${older.problem ? ` It had to fix: ${older.problem}` : ""}${known?.guidance_locked ? " The text above is locked, so it stays if you go back." : ""}`} text={older.learned} facts={older.instructions} questions={older.review_questions} action={backAction} />
  {/if}
  {#if waiting}
    <LearnedText text={waiting.learned || "No text. The lessons of this stage have nothing left to say here."} facts={waiting.hard_facts} shorter={waiting.shorter} reworded={waiting.in_paragraph} leftOut={waiting.left_out} {questionsLeftOut} questions={waiting.review_questions} action={waitingStages.length ? useAction : undefined} note={waitingNote} />
  {/if}
  {#if !stage && learning?.advice}<LearnedText note="Which model and effort fit, from what you said. It changes no setting." text={learning.advice} questions={[]} />{/if}
{/snippet}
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
  <StageQuestions questions={stage?.review_questions ?? []} onSave={(value, replaced) => saves.type({ kind: "questions", stage: id, value }, replaced)}
    locked={hasLocks ? known?.locked_questions : undefined} onLock={(question, locked) => void lock(locked, question)} />
  <NotSaved {saves} edit={saves.editOf("questions", id)} />
{/snippet}

<div data-open-stage={id} onfocusin={() => { saves.typing = id; }} onfocusout={leave}>
  <StageParts {nameField} {aside} {problem} ended={stage?.is_terminal} command={stage?.command} afterFail={canChange ? afterFail : undefined} guidanceAside={versions.length > 1 || hasLocks ? textAside : undefined} guidance={text} facts={learned ? facts : undefined} guidanceProblem={textProblem} reviewer={canChange ? reviewer : undefined} questions={stage ? questions : undefined} last={stage ? proposal : undefined} />
</div>

<style>
  .stage-name::placeholder { color:var(--tone-faint-words); font-weight:400; }
  h2.stage-name { display:flex; align-items:center; }
  @media (hover:hover) { input.stage-name:hover:not(:focus, :read-only) { background:var(--state-step); } }
  input.stage-name:focus { background:var(--stage-ground); outline:0; box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); caret-color:var(--accent-bright); }
  .learning-error { margin:var(--space-2) 0 0; color:var(--accent-error); font-size:var(--type-small); }
  .stage-reviewer { display:flex; }
  .stage-reviewer :global(.reviewer-key) { min-height:52px; width:100%; padding:0 var(--page-card-pad); border:0; border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-primary); font:inherit; font-size:var(--type-body); }
  .stage-reviewer :global(.reviewer-key:is(:hover, .is-open)) { background:var(--state-step); }
  .stage-after-fail :global(.choice) { min-height:52px; width:100%; padding:0 var(--page-card-pad); border:0; border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-primary); font-size:var(--type-body); }
  .stage-command-owner { flex:none; padding:0 var(--button-pad-x); color:var(--tone-tertiary); font-size:var(--type-button); }
</style>
