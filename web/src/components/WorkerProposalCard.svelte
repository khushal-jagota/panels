<script module lang="ts">
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  /** The decisions being sent, by proposal id, and why the last one failed. A card and the
   *  bar under its artifact are two copies of one decision, so both show it, whichever of them
   *  sent it, and the card still shows it after the artifact closed. */
  const decisionsInFlight = new SvelteSet<string>();
  const decisionFailures = new SvelteMap<string, unknown>();
  /** True once for each tab, as the draft of the note is. What the owner then edits or clears stays so. */
  function firstTime(key: string): boolean {
    try {
      if (window.sessionStorage.getItem(key)) return false;
      window.sessionStorage.setItem(key, "1");
    } catch { /* Then the note comes back each time. */ }
    return true;
  }
  function deciding(key: string): () => void {
    decisionsInFlight.add(key);
    return () => { decisionsInFlight.delete(key); };
  }
</script>

<script lang="ts">
  import { is_brief_field } from "../../../server/shared/workflow";
  import { ownAgentValue, reviewerLabel } from "../lib/ceilingHolder";
  import AnswersText from "./AnswersText.svelte";
  import Button from "./Button.svelte";
  import type { EndedPart } from "../lib/review/endedPart";
  import BriefConfiguration from "./BriefConfiguration.svelte";
  import { onDestroy, untrack, type Snippet } from "svelte";
  import StageReviewer from "./StageReviewer.svelte";
  import CeilingPicker from "./CeilingPicker.svelte";
  import { card_of_text } from "../../../server/tickets/logic/proposal_parts/contracts.ts";
  import ProposalCard from "./proposalCard/ProposalCard.svelte";
  import DraftMessage from "./drafts/DraftMessage.svelte";
  import DraftSending from "./drafts/DraftSending.svelte";
  import { afterSend } from "../lib/drafts/afterSend";
  import { draftSending } from "../lib/drafts/draftSending.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import { noteWithAnswers } from "../lib/htmlAnswers";
  import { answersIn, forgetAnswers, proposalAnswers } from "../lib/htmlAnswersKept.svelte";
  import { READ_AGAIN, SeenAnswers } from "../lib/seenAnswers";
  import type { PendingAttachment } from "../lib/conversation/attachmentUploads/contracts";
  import { editUploads, resumeDraftUploads } from "../lib/conversation/attachmentUploads/messageDraft";
  import { pendingUploadsAsPieces, publishAttachmentDraft, clearAttachmentDraft } from "../lib/conversation/attachmentUploads/uploads";
  import DraftComposer from "./conversation/DraftComposer.svelte";
  import { approvalWords } from "../../../server/tickets/logic/status_presentation";
  import { advanceTargetFor, finalApprovalFor, fieldLabelFor, preferredScopeCeilingFor, type Lifecycle } from "../lib/lifecycle";
  import { decisionIdentity, identityOf, decisionAttachments, returnedDecisions, submitReviewDecision, undoReviewDecision, waitingDecisions, type ReviewDecision } from "../lib/review/decision";
  import ReturnedDecision from "./ReturnedDecision.svelte";
  import { made as madeWord, notApplied, notMade, returnedReason } from "../lib/review/decisionWords";
  import { connectionStatus } from "../lib/liveSocket";
  import type { SavedDecision } from "../lib/review/contracts";
  import { buildProposalApproveDecision, buildProposalSendBackDecision, proposalNote } from "../lib/review/proposalState";
  import type { PendingTicketProposal, Principal, TicketDetail } from "../lib/types";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";

  let { ticketId, conversationId = null, revisionUploads = $bindable([]), proposal, lifecycle, stage, ceiling, holder, manager, onAccept, onScope, onReturn, canReturn = true, returnUnavailableReason = "This task has no conversation to send it back to.", disabled = false, revisionEditor, attachmentReadBusy = $bindable(false), holdDecisions = false, briefDetail, utilityActions, step, composerOnly = false, newVersion = false, ended }: {
    ticketId: string;
    conversationId?: string | null;
    revisionUploads?: PendingAttachment[];
    proposal: PendingTicketProposal; lifecycle: Lifecycle; stage: string; ceiling: string; holder: Principal;
    manager: { id: string; title: string } | null;
    /** `waits` says that the decision is saved here and the server does not have it yet. */
    onAccept: (waits: boolean) => Promise<unknown>;
    /** Moves the review. Only the card that shows its own header needs it. */
    onScope?: (body: Record<string,unknown>) => Promise<unknown>;
    onReturn: (waits: boolean) => Promise<unknown>;
    canReturn?: boolean;
    disabled?: boolean;
    revisionEditor?: Snippet<[() => void, boolean, ReturnType<typeof proposalNote>]>;
    attachmentReadBusy?: boolean;
    holdDecisions?: boolean;
    returnUnavailableReason?: string;
    briefDetail?: TicketDetail;
    composerOnly?: boolean;
    newVersion?: boolean;
    /** In Review, the proposal no longer waits. Its buttons make room for this line and button. */
    ended?: EndedPart & { words: string };
    step?: boolean;
    utilityActions?: Snippet;
  } = $props();
  let scopePicker = $state<{openApproval: (anchor?: HTMLElement, returnFocus?: HTMLElement | null) => void; close: () => void; readonly expanded: boolean; readonly controls: string | undefined} | undefined>();
  let mounted = true;
  onDestroy(() => { mounted = false; });
  let commandStage = $derived(lifecycle.stageOwnershipMode[stage] === "command");
  let attachmentPieces = $derived(pendingUploadsAsPieces(revisionUploads));
  let hasAttachments = $derived(revisionUploads.length > 0);
  function clearAttachments(): void {
    revisionUploads = []; clearAttachmentDraft(`proposal:${ticketId}:${proposal.proposal_id}`);
  }
  /** The note and files of a decision that did not go, back in their box. */
  async function restore(saved: SavedDecision): Promise<void> {
    const message = saved.noteAlone ?? saved.command.message ?? "";
    // Words written since then stay, under the note that did not go.
    if (message && !note.text.includes(message)) note.text = note.text ? `${message}\n\n${note.text}` : message;
    if (commandStage) return;
    let pieces;
    // Files that could not be read stay saved. The card says so.
    try { pieces = await decisionAttachments(saved); } catch (problem) { error = problem; return; }
    if (!mounted || !pieces.length || hasAttachments) return;
    const key = `proposal:${ticketId}:${proposal.proposal_id}`;
    revisionUploads = editUploads(key, { kind: "ticket", id: ticketId, expected_conversation_id: conversationId }, pieces);
    for (const file of revisionUploads) {
      if (file.uploadId) file.fileKey ??= saved.fileKeys?.[file.uploadId];
    }
    publishAttachmentDraft(key, revisionUploads);
    resumeDraftUploads(key, revisionUploads);
  }
  let decisionRow = $state<HTMLElement | null>(null);
  // Enter in the note cannot know which decision is meant, so it shows the choices: the focus
  // ring breathes once around each decision button that can be used, then leaves.
  function flashDecisions(): void {
    if (!decisionRow) return;
    decisionRow.classList.remove("flash");
    void decisionRow.offsetWidth;
    decisionRow.classList.add("flash");
  }
  let note = $derived(proposalNote(ticketId, proposal));
  const answersScope = $derived(proposalAnswers(ticketId, proposal));
  const answers = $derived(answersIn(answersScope));
  const holds = $derived(holdDecisions || answers.waits);
  const seen = new SeenAnswers(() => answers.text);
  /** The answers at the press of Approve, before the choice of the next review. */
  let approved = "";
  function isSeen(text: string): boolean {
    error = text === answers.text ? null : READ_AGAIN;
    return !error;
  }
  /** The decision on this proposal that waits for the server, and an earlier one that did not count. */
  const waitingDecision = $derived($waitingDecisions.find(entry => identityOf(entry) === decisionKey));
  const allBack = $derived(waitingDecision ? [] : $returnedDecisions.filter(entry => entry.ticketId === ticketId));
  const cameBack = $derived(allBack.at(0));
  // The note goes back in the box only for the same step. The Ticket can be at another one now.
  const notesBack = $derived(allBack.filter(entry => entry.command.field === proposal.field));
  const returnedDecision = $derived(cameBack && notesBack.includes(cameBack) ? cameBack : undefined);
  // Review moves on to its next card. The Ticket page stays, and says what waits.
  const made = $derived(revisionEditor ? undefined : waitingDecision);
  const offline = $derived($connectionStatus === "unreachable" || $connectionStatus === "offline");
  const canUndo = $derived(offline && made?.lastTryAt === null);
  $effect(() => {
    if (ended) return;
    // A newer version of the proposal has its own box.
    for (const back of notesBack)
      if (firstTime(`panels:decision-put-back:${back.operationId}:${proposal.proposal_id}`)) untrack(() => void restore(back));
  });
  async function undo(): Promise<void> {
    const undone = await undoReviewDecision(decisionKey).catch((problem) => { error = problem; return null; });
    if (undone) await restore(undone);
  }
  let resolved = $state(false);
  let error = $state<unknown>(null);
  let newStage = $derived(advanceTargetFor(lifecycle, stage, ""));
  const plan = $derived(briefDetail?.stage_reviewers);
  const nextCeiling = $derived(plan ? lifecycle.stageOrder.slice(lifecycle.stageOrder.indexOf(stage)+1).find(id=>plan[id]) ?? "done" : preferredScopeCeilingFor(lifecycle,newStage));
  let originalPlan: TicketDetail["stage_reviewers"];
  let finalApproval = $derived(finalApprovalFor(lifecycle, stage));
  // With no later review saved there is no next review to pick, so Approve keeps the plan and asks nothing.
  let approvesDirectly = $derived(finalApproval || nextCeiling === "done");
  let decisionKey = $derived(decisionIdentity(ticketId, proposal.proposal_id));
  let busy = $derived(decisionsInFlight.has(decisionKey));
  /** Send and its result, for a message that the User sends from here. */
  const sending = $derived(proposal.draft ? draftSending(ticketId, proposal, proposal.draft) : null);
  const goesOut = $derived(sending?.goesOut ?? false);
  const locked = $derived(disabled || busy || resolved || !!waitingDecision || goesOut);
  let visibleError = $derived(error ?? decisionFailures.get(decisionKey));
  async function decide(decision: ReviewDecision, submitted: string, moveOn: (waits: boolean) => Promise<unknown>): Promise<void> {
    const key = decisionKey;
    const scope = answersScope;
    const submittedNote = note;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    try {
      const outcome = await submitReviewDecision(ticketId, proposal.field, decision, answers.count ? submitted : undefined);
      if (outcome === "came_back") return;
      submittedNote.clearSubmitted(submitted);
      if (outcome === "went_through") forgetAnswers(scope);
      // Run this before checking mounted/decisionKey: the refresh that the decision
      // starts can clear pending_proposal and unmount this bar first.
      await moveOn(outcome === "waiting");
      if (!mounted || decisionKey !== key) return;
      clearAttachments();
      resolved = outcome === "went_through";
    } catch (problem) { decisionFailures.set(key, problem); }
    finally { done(); }
  }
  async function sendApproval(change: { ceiling?: string; holder: Principal | null }): Promise<void> {
    if (!change.holder || locked || holdDecisions || attachmentReadBusy || !isSeen(approved)) return;
    const text = note.text;
    await decide(buildProposalApproveDecision({
      proposal: { proposal_id: proposal.proposal_id },
      message: noteWithAnswers(text, approved),
      attachments: attachmentPieces,
      finalApproval,
      expectedReviewers: originalPlan,
      nextCeiling: change.ceiling,
      nextHolder: change.holder
    }), text, onAccept);
  }
  async function sendBack(message: string): Promise<void> {
    if (is_brief_field(proposal.field) || locked || !canReturn || holds || attachmentReadBusy || (!message.trim() && !hasAttachments && !answers.changed)) return;
    await decide(buildProposalSendBackDecision({
      proposal: { proposal_id: proposal.proposal_id },
      message: noteWithAnswers(message, answers.text),
      attachments: attachmentPieces
    }), message, onReturn);
  }
  let pressedHere = $state(false);
  async function press(answer: "send" | "went_out" | "not_sent"): Promise<void> {
    if (!sending || locked || holdDecisions || attachmentReadBusy) return;
    if (hasAttachments && answer !== "not_sent") {
      error = { code: "validation", message: "A file in your note goes only with Send back. Remove it first." };
      return;
    }
    error = null;
    const submitted = note, text = note.text;
    pressedHere = answer !== "not_sent";
    if (await sending.press(answer, text) && answer === "went_out") submitted.clearSubmitted(text);
  }
  // A press that did not end the proposal gives its note back, also on another device.
  $effect(() => {
    const view = sending?.view;
    if (view?.note && view.state === "sent") { const sent = view.note; untrack(() => note.clearSubmitted(sent)); }
    if (!view?.note || !["failed", "unknown", "waits"].includes(view.state)) return;
    const { card_id, note: words } = view;
    if (firstTime(`panels:draft-note-back:${card_id}:${view.state}`)) untrack(() => { if (!note.text) note.text = words; });
  });
  // Review goes on to its next card. What went out from another device stays, as each ended card does.
  let movedOn = false;
  $effect(() => {
    if (!pressedHere || movedOn || !(ended || sending?.view?.state === "sent")) return;
    movedOn = true;
    void untrack(() => onAccept(false));
  });
  // An empty box keeps its height, so the text above it does not move. One with words stays to be read.
  const noteStays = $derived(ended ? untrack(() => Boolean(note.text.trim() || hasAttachments)) : true);
  let revisionSlot = $state<HTMLElement | null>(null);
  let askingForNote = $state(false);
  $effect(() => { if (note.text.trim() || hasAttachments || answers.changed) askingForNote = false; });
  function sendItBack(event: MouseEvent): void {
    if (!canReturn || holds || attachmentReadBusy || !isSeen(seen.take(event))) return;
    const message = note.text;
    if (message.trim() || hasAttachments || answers.changed) void sendBack(message);
    else {
      askingForNote = true;
      revisionSlot?.querySelector<HTMLElement>("textarea")?.focus();
    }
  }
  function approve(event: UIEvent): void {
    const button = event.currentTarget as HTMLElement;
    approved = seen.take(event);
    if (approvesDirectly) {
      originalPlan=plan;
      void sendApproval({ holder, ...(finalApproval ? {} : { ceiling:"done" }) });
    } else if (scopePicker?.expanded) scopePicker.close();
    else openApproval(button);
  }
  // The stage picker gives focus back to where the owner was: the note when they approved from
  // it, else the page. Never to Approve.
  function openApproval(button: HTMLElement): void {
    const from = document.activeElement;
    originalPlan=plan;
    scopePicker?.openApproval(button, from instanceof HTMLElement && revisionSlot?.contains(from) ? from : null);
  }

  // Keep the approval panel outside the clipped fold.
  export const stepHeader = { picker, /* Undo stays usable while a decision waits. */ get inert() { return locked && !made; } };
</script>

{#snippet picker()}
  <CeilingPicker externalTrigger newStage={stage} {lifecycle} {ceiling} {holder} {manager} below={!composerOnly} pendingStage={stage}
    reviewers={plan} agent={briefDetail && ownAgentValue(briefDetail)} approvalCeiling={nextCeiling} bind:controller={scopePicker}
    holderLabel={(value) => value && value.kind !== "owner" ? reviewerLabel(value) : "You"} onComplete={(change) => void sendApproval(change)} />
{/snippet}

{#snippet mark(decision: "approve" | "send_back")}
  {#if decision === "approve"}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5" /></svg>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 9.5 2.5 6 6 2.5" /><path d="M2.5 6h7a3.5 3.5 0 0 1 0 7H8" /></svg>{/if}
{/snippet}

{#snippet notices()}
  {#if ended}{:else if !is_brief_field(proposal.field) && !canReturn}<p class="return-unavailable" data-return-unavailable>{returnUnavailableReason}</p>{/if}
  {#if visibleError && !ended}<ErrorLine error={visibleError} />{/if}
{/snippet}

{#snippet textPart()}
  {#if !composerOnly && !step}
  <div class="proposal-prose">{#if proposal.draft}<DraftMessage {ticketId} draftId={proposal.draft} card={proposal.card} />{:else}<ProposalCard card={proposal.card ?? card_of_text(proposal.body)} />{/if}</div>
  {/if}
  {#if !composerOnly && proposal.command_run}
    <p class="command-run" data-command-run>
      <span data-proposed-by>Proposed by the command</span>
      <a href={`/files/tickets/${encodeURIComponent(ticketId)}/artifacts/${proposal.command_run.run_record}/run.json`} target="_blank" rel="noopener">Run record</a>
      {#if proposal.command_run.checkout_changed}<span class="checkout-changed" data-checkout-changed>Checkout changed during the run</span>{/if}
    </p>
  {/if}
  {#if !composerOnly && is_brief_field(proposal.field) && briefDetail?.employee_configuration_editable}<div class="context" inert={!!ended}><BriefConfiguration detail={briefDetail} /></div>{/if}
{/snippet}

{#snippet decisionPart()}
  {#if made?.command.message?.trim()}<p class="decision-kept">{made.command.message}</p>{/if}
  {#if answers.count && !made}<div class="answers-go" data-answers-go><p role="status">{answers.count === 1 ? "This answer goes" : `These ${answers.count} answers go`} with your decision:</p><AnswersText text={answers.text} /></div>{/if}
  {#if sending && !made}<DraftSending {sending} />{#if !goesOut && !ended}<p class="after-send" data-after-send>{afterSend(lifecycle, stage, plan, sending.held)}</p>{/if}{/if}
  <div class="revision" hidden={!!made || goesOut} style:visibility={noteStays ? undefined : "hidden"} bind:this={revisionSlot} data-asking-for-note={askingForNote || undefined}>
    {#if revisionEditor}{@render revisionEditor(flashDecisions, askingForNote, note)}{:else}
      <DraftComposer draftKey={`proposal:${ticketId}:${proposal.proposal_id}`} uploadDestination={{ kind: "ticket", id: ticketId, expected_conversation_id: conversationId }} bind:uploads={revisionUploads} bind:value={note.text} bind:intakeBusy={attachmentReadBusy}
        attachmentsHidden={commandStage}
        placeholder={askingForNote ? "Add a note to send back" : "Add a note…"}
        inputAttributes={{ "data-revision-note": "" }} onsubmit={flashDecisions} />
    {/if}
  </div>
  <div class="actions" hidden={goesOut && !ended} data-made={made ? "" : undefined}>
    {#if utilityActions}<div class="utilities">{@render utilityActions()}</div>{/if}
    <div class="decision" bind:this={decisionRow} onanimationend={() => decisionRow?.classList.remove("flash")}>
      {#if ended}
        <Button variant="secondary" data-review-leave-ended onclick={ended.leave}>{ended.label}</Button>
      {:else if made}
        <span class="decision-made" role="status">{@render mark(made.command.decision)}<b>{madeWord(made)}</b><span>{offline ? "Goes when you're back online." : made.held ? "Waits to be sent." : "Sending…"}</span></span>
        {#if canUndo}<Button variant="secondary" data-undo-decision onclick={() => void undo()}>Undo</Button>{/if}
      {:else}
      {#if !is_brief_field(proposal.field)}
        <Button variant="secondary" data-send-back {...shortcutAttributes("sendBack")} disabled={locked || !canReturn || holds || attachmentReadBusy}
          {...seen.press} onclick={sendItBack}>{@render mark("send_back")}Send back</Button>
      {/if}
      {#if sending}
        <!-- No key sends: only a press on this button does. -->
        {#each sending.choices as choice (choice.answer)}
          <Button variant={choice.answer === "send" ? "primary" : "secondary"} data-draft={choice.answer} disabled={locked || choice.disabled || holdDecisions || attachmentReadBusy} onclick={() => void press(choice.answer)}>{#if choice.answer === "send"}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M14 2 7.2 8.8M14 2 9.7 14l-2.5-5.2L2 6.3z" /></svg>{/if}{choice.label}</Button>
        {/each}
      {:else}
      <!-- Approve wears Send back's fill (owner): its place, furthest right, marks it. -->
      <Button variant="secondary" data-accept {...shortcutAttributes("approve")} aria-haspopup={approvesDirectly ? undefined : "listbox"} aria-expanded={approvesDirectly ? undefined : scopePicker?.expanded ?? false} aria-controls={approvesDirectly ? undefined : scopePicker?.controls}
        {...seen.press} onkeydown={(event: KeyboardEvent) => { seen.press.onkeydown(event); if (!approvesDirectly && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); approved = seen.take(event); openApproval(event.currentTarget as HTMLElement); } }} disabled={locked || holds || attachmentReadBusy || (!finalApproval && !nextCeiling)}
        onclick={approve}>{@render mark("approve")}{approvalWords(finalApproval).action}</Button>
      {/if}
      {/if}
    </div>
  </div>
  {#if ended}<p class="decision-line" role="status" data-review-ended>{ended.words}</p>
  {:else if returnedDecision}
    <p class="decision-line" role="status" data-decision-returned>
      {#if holder.kind === "owner"}<b>{notMade(returnedDecision)}.</b> {returnedReason(returnedDecision, proposal.proposal_id)}
      {:else}{notApplied(returnedDecision)}{/if}
    </p>
  {:else if cameBack}
    <div class="decision-earlier"><ReturnedDecision decision={cameBack} /></div>
  {/if}
{/snippet}

<section inert={stepHeader.inert && !ended} class="worker-proposal" class:in-step={!!step} data-proposal-id={proposal.proposal_id} data-proposal-created-at={proposal.created_at} class:composer-only={composerOnly} data-approval-block={step || ended ? undefined : ""} data-artifact-origin="proposal" data-answers-scope={answersScope} data-mode="pending" data-field={proposal.field}>
  {#if !composerOnly && !step}
  <div class="proposal-line" data-proposal-header>
    <h2>{newVersion ? "New version – " : ""}{fieldLabelFor(lifecycle, proposal.field)}</h2>
    {#if briefDetail && onScope && !ended}<StageReviewer {stage} stageLabel={fieldLabelFor(lifecycle, proposal.field)} detail={briefDetail} pending save={onScope} />{/if}
  </div>
  {/if}
  {#if step}
    <div class="step-content">{@render textPart()}{@render decisionPart()}{@render notices()}</div>
  {:else}
    {@render textPart()}
    {@render decisionPart()}
    {@render picker()}
    {@render notices()}
  {/if}
</section>
<style>
  .worker-proposal { --decision-button-height:var(--button-main-height); padding:var(--page-card-pad); background:var(--page-card-fill); box-shadow:var(--page-card-lift); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); }
  .worker-proposal.composer-only { padding:0; background:none; box-shadow:none; border:0; border-radius:0; }
  .worker-proposal.composer-only > .revision { margin-top:0; }
  /* The header of a Ticket page's step: the stage at the left, its Reviewer key at the right. */
  .proposal-line { display:flex; align-items:stretch; justify-content:space-between; gap:var(--space-2); min-height:var(--button-main-height); margin:calc(-1 * var(--space-2)) calc(-1 * var(--space-2)) 0 0; }
  h2 { align-self:center; margin:0; font:var(--cv-weight-label) var(--cv-type-ui)/var(--cv-leading-ui) var(--cv-font); letter-spacing:0; color:var(--cv-narration-ink); }
  /* The proposal's first paragraph leads at the section-head size, at 500 so the page title stays the one peak; the rest
     is body text, all in the primary tone. It fills the card's inner width, edge to edge with the note and
     the decisions below it (owner's choice), rather than stopping at the prose measure. */
  .proposal-prose { --card-bleed:var(--page-card-pad); margin-top:var(--space-2); color:var(--tone-primary); }
  .proposal-prose > :global(:where(.markdown-host) .markdown) { font-family:var(--font-ui); font-size:var(--type-body); font-weight:var(--weight-body); line-height:var(--leading-body); color:var(--tone-primary); }
  .worker-proposal:not(.in-step) .proposal-prose > :global(:where(.markdown-host) .markdown > p:first-child), .worker-proposal:not(.in-step) .proposal-prose > :global(:where(.markdown-host) .markdown:first-child > :first-child:is(p)) { margin-bottom:var(--space-3); font-size:var(--type-page-section); font-weight:var(--weight-page-lead); line-height:22px; color:var(--tone-strong); }
  .actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--space-2); margin-top:var(--space-5); }
  .return-unavailable { color:var(--tone-tertiary); font-size:var(--type-small); margin:var(--space-2) 0 0; }
  .revision { margin-top:var(--space-5); min-width:0; }
  .after-send { margin:var(--space-5) 0 0; font-size:var(--type-small); line-height:18px; color:var(--tone-secondary); }
  .after-send + .revision { margin-top:var(--space-2); }
  .answers-go { margin:var(--space-5) 0 0; font-size:var(--type-small); line-height:18px; color:var(--tone-tertiary); }
  .answers-go > p { margin:0; }
  .answers-go + .revision { margin-top:var(--space-2); }
  .composer-only > .answers-go { margin-top:0; }
  .revision[data-asking-for-note] :global(.chat-box) { border-color:var(--accent-bright); }
  .decision :global(.button) { height:var(--decision-button-height); padding-inline:18px; }
  .decision :global(.button:is([data-accept], [data-send-back], [data-draft]) svg) { fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .decision :global(.button:is([data-accept], [data-send-back]):hover:not(:disabled)) { background:var(--control-decision-fill-hover); color:var(--control-lit-ink); }
  .decision-earlier { grid-column:1 / -1; margin-top:var(--space-5); }
  .decision-line { grid-column:1 / -1; margin:var(--space-3) 0 0; text-align:right; font-size:var(--type-small); line-height:18px; color:var(--tone-secondary); }
  .decision-line b, .decision-made b { font-weight:500; color:var(--tone-primary); }
  /* The Ticket page while a decision waits: the note as a quote, then what was decided, and Undo at the end. */
  .decision-made { display:inline-flex; align-items:center; gap:var(--space-2); min-height:var(--cv-composer-rest-height); font-size:var(--type-small); color:var(--tone-secondary); }
  .decision-made svg { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .actions[data-made] .decision { width:100%; }
  .actions[data-made] .decision :global(.button) { margin-left:auto; }
  .decision-kept { max-height:192px; margin:var(--space-4) 0 0; padding-left:var(--space-3); overflow:auto; border-left:var(--border-strong) solid rgb(var(--lift-rgb) / 14%); color:var(--tone-secondary); white-space:pre-wrap; overflow-wrap:anywhere; }
  .step-content > .decision-kept { margin-left:calc(var(--list-inset) - var(--page-card-pad) - var(--border-hairline)); }
  .context { margin-top:var(--space-4); }
  .command-run { display:flex; gap:var(--space-2); align-items:baseline; margin:var(--space-3) 0 0; font-size:var(--type-xs); }
  /* In a step, the line stands under the proposal's text. */
  .step-content .command-run { padding-left:calc(var(--list-inset) - var(--control-pad)); }
  .checkout-changed { color:var(--text-strong); }
  .utilities { display:flex; align-items:center; gap:var(--space-2); margin-right:calc(var(--space-4) - var(--space-2)); }
  .decision { display:flex; align-items:center; gap:var(--space-2); }
  @media (max-width:720px) { .decision { flex-wrap:wrap; justify-content:flex-end; } }
  .decision:global(.flash) :global(.button:not(:disabled)) { animation:decision-flash calc(var(--pulse-in) + var(--pulse-hold) + var(--pulse-out)) ease-in-out; outline-offset:2px; }
  @keyframes decision-flash {
    0%, 100% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 0%, transparent); }
    50% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }
  @media (prefers-reduced-motion:reduce) {
    .decision:global(.flash) :global(.button:not(:disabled)) { animation:none; outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }
  /* On both proposal screens the card ends in one
     row: the note, then Send back and Approve; Skip and Open ticket stand in the page's top
     band, as staging (owner's choice). On a phone the decisions go under the note. */
  :is(.worker-proposal, .step-content):has(> .revision) { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:var(--space-2); align-items:end; }
  :is(.worker-proposal, .step-content):has(> .revision) > * { grid-column:1 / -1; }
  :is(.worker-proposal, .step-content):has(> .revision) > .revision { grid-column:1; }
  :is(.worker-proposal, .step-content):has(> .revision) > .actions { grid-column:2; margin-top:0; }
  :is(.worker-proposal, .step-content):has(> .revision) > .actions[data-made] { grid-column:1 / -1; margin-top:var(--space-3); }
  .step-content:has(> .revision) > .actions[data-made] { padding-left:calc(var(--list-inset) - var(--page-card-pad) - var(--border-hairline)); }
  .revision[hidden], .actions[hidden] { display:none; }
  :is(.worker-proposal, .step-content):has(> .revision) > .actions .decision :global(.button) { height:var(--cv-composer-rest-height); border-radius:var(--cv-surface-radius); }
  @media (max-width:720px) {
    .decision { flex-wrap:wrap; justify-content:flex-end; }
    :is(.worker-proposal, .step-content):has(> .revision) > .actions { grid-column:1 / -1; margin-top:var(--space-3); }
  }
  /* The picker's own trigger is hidden here, so its empty line must not add height. */
  .worker-proposal > :global(div:has(> [data-ceiling-picker])) { display:flex; }
  .worker-proposal.in-step { background:none; box-shadow:none; padding:0; border:0; }
  .step-content { --control-pad:calc(var(--page-card-pad) + var(--border-hairline)); padding:0 var(--control-pad) var(--cv-s4); }
</style>
