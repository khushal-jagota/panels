<script lang="ts">
  import { command_note } from "../../../server/shared/commandNote";
  import LinkedText from "./LinkedText.svelte";
  import { linkLabels } from "../lib/markdownLinks";
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../lib/connectionSign";
  /** A question, permission ask or key request that waits on the owner, answered from Review.
   *
   * The ask itself is read from the conversation, as the conversation page reads it, and the
   * answer goes through the same two routes. Nothing here decides what the agent does next: a
   * permission ask answers with one of its own options, and a question with its options or the
   * owner's own words. A key request is named by the conversation's record and outlives its
   * turn, so it is drawn from the record, with the same form the conversation shows. Inside a
   * Ticket's card it is one part of that card. For a Manager or the Chief it is the whole card,
   * with the same top band as a message.
   */
  import { onMount, untrack, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import ReviewHead from "./ReviewHead.svelte";
  import ReviewTopLine from "./ReviewTopLine.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ReviewEndedLine from "./ReviewEndedLine.svelte";
  import type { EndedPart } from "../lib/review/endedPart";
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import type { PendingAttachment } from "../lib/conversation/attachmentUploads/contracts";
  import { pendingUploadsAsPieces, clearAttachmentDraft } from "../lib/conversation/attachmentUploads/uploads";
  import DraftComposer from "./conversation/DraftComposer.svelte";
  import DeclineConfirm from "./conversation/DeclineConfirm.svelte";
  import { recallDraftUploads } from "../lib/conversation/attachmentUploads/localSends";
  import ConnectionCard from "./connections/ConnectionCard.svelte";
  import KeyRequestCard from "./connections/KeyRequestCard.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { withinScreenWait } from "../lib/mutate";
  import type { ReviewAskItem } from "../lib/types";
  import { machineName } from "../lib/ticketMachines";
  import { readKnownMachines } from "../lib/machines/knownMachines.svelte";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { reviewQuestion } from "../lib/review/prepare";
  import { shownAsk } from "../lib/review/asks";
  import {
    answerPermissionAsk,
    answerUserInput,
    declineUserInput,
    readConversation,
    type ConversationView,
    type UserInputAnswers
  } from "../lib/conversation/wire";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { executorAnswerAvailable, executorAnswerSentence } from "../lib/conversation/executorEvidence";
  import { readableConversationDetail } from "../lib/conversation/conversationDetail";
  import {
    completeUserInputAnswers,
    declineLosesAnswer,
    filesRefusedNote,
    emptyUserInputDraft,
    finishUserInputDraft,
    recallUserInputDraft,
    rememberUserInputDraft,
    withOwnAnswer,
    toggleUserInputChoice,
    userInputAnswerFor,
    reviewUploadDraftKey,
    savedAnswerFiles,
    type SavedUserInputDraft,
    type UserInputDraft
  } from "../lib/conversation/userInput";

  let { item, onSkip, onResolved, onBusy, onAnswered, ended, embedded = false, footer }: {
    /** The server took an answer from here. The card can stay until the queue drops the ask. */
    onAnswered?: () => void;
    ended?: EndedPart;
    item: ReviewAskItem;
    onSkip: () => void;
    onResolved: () => void;
    onBusy?: (busy: boolean, conversationId: string) => void;
    embedded?: boolean;
    footer?: Snippet;
  } = $props();

  // The route keys this card by its conversation, so the item never changes under it.
  const conversationId = untrack(() => item.conversation_id);
  let view = $state.raw<ConversationView | null>(null);
  let loaded = $state(false);
  let error = $state<unknown>(null);
  let busy = $state(false);
  let note = $state<string | null>(null);
  let noteSaved = $state(false);
  let noteDeclined = $state(false);
  const machines = readKnownMachines(() => !!view?.machine_id);
  const destinationName = $derived(machineName(undefined, view?.machine_id, machines.list));
  const displayedNote = $derived(noteSaved ? executorAnswerSentence("saved", destinationName, noteDeclined) : note);
  let draft = $state<UserInputDraft>(emptyUserInputDraft());
  let savedDraft: SavedUserInputDraft | null = null;
  let draftRequestId = $state("");
  let attachmentDrafts = $state<Record<string, { uploads: PendingAttachment[]; busy: boolean }>>({});
  let attachmentReadBusy = $derived(Object.values(attachmentDrafts).some((value) => value.busy));
  function releaseAttachments(): void {
    for (const questionId of Object.keys(attachmentDrafts)) {
      clearAttachmentDraft(reviewUploadDraftKey(conversationId, draftRequestId, questionId));
    }
    attachmentDrafts = {};
  }
  let destroyed = false;


  let shown = $derived(shownAsk(item, view));
  let permission = $derived(shown.permission);
  let userInput = $derived(shown.userInput);
  let credentialRequest = $derived(item.pending_ask?.kind === "credential_request" ? item.pending_ask.request : null);
  let connectionCard = $derived(item.pending_ask?.kind === "connection_card" ? item.pending_ask.card : null);
  let from = $derived(item.owner_kind === "ticket" ? "the task" : item.owner_kind === "manager" ? "the Manager" : "the Boss");
  let available = $derived(
    permission
      ? executorAnswerAvailable(view, "permission", permission.ask_id)
      : userInput
        ? executorAnswerAvailable(view, "user_input", userInput.request_id)
        : false
  );
  let answerAttachments = $derived(Object.fromEntries(Object.entries(attachmentDrafts).map(([id, entry]) => [id, pendingUploadsAsPieces(entry.uploads)])));
  let answers = $derived(userInput ? completeUserInputAnswers(draft, userInput.questions, answerAttachments) : null);
  let filesNote = $derived(userInput ? filesRefusedNote(userInput.questions, answerAttachments) : null);
  let detail = $derived(readableConversationDetail(permission?.detail));
  let commandNote = $derived(command_note(permission?.detail));
  $effect(() => {
    const active = busy || attachmentReadBusy;
    untrack(() => onBusy?.(active, conversationId));
  });
  function editAnswer(next: UserInputDraft, step: number): void {
    if (!userInput) return;
    draft = next;
    // Open the conversation at the question just edited. Keep its saved file references.
    rememberUserInputDraft(conversationId, {
      requestId: draftRequestId, step, draft, inheritedText: savedDraft?.inheritedText,
      attachmentsByQuestion: savedDraft?.attachmentsByQuestion ?? {}
    });
  }
  function prepareQuestionDraft(next: ConversationView): void {
    const id = next.pending_user_input?.request_id ?? "";
    if (id === draftRequestId) return;
    releaseAttachments();
    draftRequestId = id;
    const questions = next.pending_user_input?.questions ?? [];
    savedDraft = id ? recallUserInputDraft(conversationId, { requestId: id, questions }) : null;
    draft = savedDraft?.draft ?? emptyUserInputDraft();
    attachmentDrafts = Object.fromEntries(questions.map((question) => [question.question_id, { uploads: [], busy: false }]));
  }

  async function load(initial = false): Promise<void> {
    try {
      const read = initial ? await queryClient.fetchQuery(reviewQuestion(item)) : await readConversation(conversationId);
      if (destroyed) return;
      // Install each entry before its field can publish default upload/read state.
      prepareQuestionDraft(read);
      view = read;
      error = null;
      loaded = true;
    } catch (problem) {
      if (!destroyed) error = problem;
    }
  }
  onMount(() => {
    void load(true);
    return () => { destroyed = true; };
  });

  /** The ask that the server took an answer for. The card can stay for a moment after
   *  that, and a second press must not send a second answer. */
  let answered: string | null = null;
  function sentence(fate: "applied" | "saved" | "refused", refused: string, declined = false): string | null {
    noteSaved = fate === "saved";
    noteDeclined = declined;
    return fate === "refused" ? refused : null;
  }
  /** The answer this card sent closed the ask. Only its own answer says so: a read that finds
   *  no ask is not one, as a key request or a not yet published ask waits outside the read. */
  function resolveIfClosed(): void {
    if (!destroyed && view && !view.pending_permission_ask && !view.pending_user_input) onResolved();
  }
  async function answerPermission(optionId: string): Promise<void> {
    const ask = permission;
    if (!ask || busy || !available || answered === ask.ask_id) return;
    busy = true;
    error = null;
    note = null;
    noteSaved = false;
    try {
      const pressedIn = conversationId;
      await reachPanels(NOT_DONE_UNREACHABLE);
      // An answer that waited goes only to the ask it was pressed on, and only while this card shows it.
      if (destroyed || conversationId !== pressedIn || permission?.ask_id !== ask.ask_id) return;
      const { fate } = await answerPermissionAsk(conversationId, ask.ask_id, optionId);
      if (fate !== "refused") { answered = ask.ask_id; onAnswered?.(); }
      note = sentence(fate, "The backend did not take that answer. Open the conversation to stop the turn.");
      if (fate === "refused") return;
      await withinScreenWait(load());
      resolveIfClosed();
    } catch (problem) {
      error = problem;
    } finally {
      busy = false;
    }
  }
  let declineConfirm = $state<DeclineConfirm | null>(null);
  const canDeclineNow = (requestId: string) => !destroyed && userInput?.request_id === requestId && Boolean(userInput.can_decline)
    && !busy && !attachmentReadBusy && available && answered !== requestId;
  function wouldLoseAnswer({ request_id, questions }: NonNullable<typeof userInput>): boolean {
    const key = messageDraftKey({ kind: item.owner_kind, id: item.owner_id });
    const files = [...Object.values(answerAttachments).flat(), ...Object.values(savedDraft?.attachmentsByQuestion ?? {}).flat(),
      ...savedAnswerFiles(key, conversationId, { requestId: request_id, questions })];
    return declineLosesAnswer(questions, draft, files,
      { words: savedDraft?.inheritedText, files: recallDraftUploads(key) });
  }
  /** Refuses the whole question. The turn runs on: this is not Stop. */
  async function declineQuestion(): Promise<void> {
    const request = userInput;
    if (!request || !canDeclineNow(request.request_id)) return;
    if (wouldLoseAnswer(request) && (!await declineConfirm?.ask() || !canDeclineNow(request.request_id))) return;
    busy = true;
    error = null;
    note = null;
    noteSaved = false;
    try {
      const pressedIn = conversationId;
      await reachPanels(NOT_DONE_UNREACHABLE);
      if (destroyed || conversationId !== pressedIn || userInput?.request_id !== request.request_id) return;
      const { fate } = await declineUserInput(conversationId, request.request_id);
      if (fate !== "refused") { answered = request.request_id; onAnswered?.(); }
      note = sentence(fate, "The backend did not take that decline. Answer the question or open the conversation to stop the turn.", true);
      if (fate === "refused") return;
      finishUserInputDraft(conversationId, { requestId: request.request_id, questions: request.questions }, {},
        messageDraftKey({ kind: item.owner_kind, id: item.owner_id }));
      releaseAttachments();
      await withinScreenWait(load());
      resolveIfClosed();
    } catch (problem) {
      error = problem;
    } finally {
      busy = false;
    }
  }
  async function submitUserInput(): Promise<void> {
    const request = userInput;
    if (!request || !answers || busy || attachmentReadBusy || !available || answered === request.request_id) return;
    busy = true;
    error = null;
    note = null;
    noteSaved = false;
    try {
      const pressedIn = conversationId;
      const submitted = answers;
      await reachPanels(NOT_DONE_UNREACHABLE);
      // Answers that waited go only to the question they were given for, and only while this card shows it.
      if (destroyed || conversationId !== pressedIn || userInput?.request_id !== request.request_id) return;
      const key = messageDraftKey({ kind: item.owner_kind, id: item.owner_id });
      const { fate } = await answerUserInput(conversationId, request.request_id, submitted);
      if (fate !== "refused") { answered = request.request_id; onAnswered?.(); }
      note = sentence(fate, "The backend did not take those answers. Try again.");
      if (fate === "refused") return;
      finishUserInputDraft(conversationId, { requestId: request.request_id, questions: request.questions }, submitted, key);
      releaseAttachments();
      await withinScreenWait(load());
      resolveIfClosed();
    } catch (problem) {
      error = problem;
    } finally {
      busy = false;
    }
  }
</script>

<div data-review-ask-card data-review-item-type="ask" data-conversation-id={conversationId}>
  {#if !embedded}
    <ReviewTopLine card={{ item, onSkip, skipDisabled: busy }} />
    <ReviewHead recap={item.recap}>
      {#snippet title()}<h1 class="review-ticket-title" data-page-title>{linkLabels(item.title)}</h1>{/snippet}
    </ReviewHead>
  {/if}
  <SkeletonRegion shape="block" loading={!loaded && !error} loadingText="Loading question...">
    {#if permission || userInput}
      <section class="ask" data-review-card data-review-ask={permission ? "permission" : "question"} data-artifact-origin={`ask:${conversationId}`} class:ask--alone={!embedded}>
        <div class="ask-line"><h2>{permission ? "Permission" : "Question"}</h2></div>
        {#if permission}
          <p class="ask-lead"><LinkedText text={permission.title} /></p>
          {#if commandNote}<p class="ask-from-app" data-review-ask-from-app><strong>Regular Staff:</strong> {commandNote}</p>{/if}
          {#if detail}<pre class="ask-detail" data-review-ask-detail>{detail}</pre>{/if}
          <div class="ask-actions">
            {#each permission.options as option (option.option_id)}
              <Button variant="secondary" data-review-ask-option={option.option_id} disabled={busy || !available || !!ended} onclick={() => void answerPermission(option.option_id)}>{linkLabels(option.label)}</Button>
            {/each}
          </div>
        {:else if userInput}
          {#each userInput.questions as question, step (question.question_id)}
            <div class="ask-question" data-review-ask-question={question.question_id}>
              {#if question.header}<div class="ask-header">{linkLabels(question.header)}</div>{/if}
              <p class="ask-lead"><LinkedText text={question.question} /></p>
              {#if question.options.length}
                <div class="ask-choices" role="group" aria-label="Answers">
                  {#each question.options as option, index (option.label)}
                    <button type="button" class="ask-choice" data-review-ask-choice={option.label}
                      aria-pressed={(draft.selected[question.question_id] ?? []).includes(option.label)}
                      disabled={busy || !available || !!ended}
                      onclick={() => { editAnswer(toggleUserInputChoice(draft, question, option.label), step); }}>
                      <span class="ask-choice-text"><span>{linkLabels(option.label)}</span>{#if option.description}<span class="ask-choice-description">{linkLabels(option.description)}</span>{/if}</span>
                      <span class="ask-number" aria-hidden="true">{index + 1}</span>
                    </button>
                  {/each}
                </div>
              {/if}
              {#if question.allow_other || question.options.length === 0}
                {@const attachmentDraft = attachmentDrafts[question.question_id]}
                {#if attachmentDraft}
                <div class="ask-own-words">
                  <DraftComposer
                    draftKey={reviewUploadDraftKey(conversationId, draftRequestId, question.question_id)}
                    uploadDestination={{ kind: "conversation", id: conversationId, expected_conversation_id: conversationId }}
                    bind:uploads={attachmentDraft.uploads}
                    bind:intakeBusy={attachmentDraft.busy}
                    onError={(problem) => { error = problem; }}
                    bind:value={
                      () => draft.other[question.question_id] ?? "",
                      (text) => editAnswer(withOwnAnswer(draft, question, text), step)
                    }
                    placeholder={question.options.length ? "Or type an answer…" : "Type an answer…"}
                    label="Your answer"
                    disabled={busy || !available}
                    inputAttributes={{ "data-review-ask-own-words": question.question_id }} />
                </div>
                {/if}
              {:else}
                <p class="ask-note" data-composer-attachment-unavailable>This question only accepts the listed choices. Answer with a listed choice, then attach files in a message.</p>
              {/if}
            </div>
          {/each}
          {#if filesNote}<p class="ask-note" role="alert" data-review-ask-files-refused>{filesNote}</p>{/if}
          <div class="ask-actions" style:visibility={ended ? "hidden" : undefined}>
            <Button variant="secondary" data-review-ask-send disabled={busy || attachmentReadBusy || !available || !answers} onclick={() => void submitUserInput()}>Send answer</Button>
            {#if userInput.can_decline}
              <Button variant="secondary" data-review-ask-decline disabled={busy || attachmentReadBusy || !available} onclick={() => void declineQuestion()}>Decline</Button>
            {/if}
          </div>
          {#if userInput.can_decline}<DeclineConfirm bind:this={declineConfirm} subject={`${conversationId}:${userInput.request_id}`} />{/if}
        {/if}
        {#if displayedNote}<p class="ask-note" data-review-ask-note>{displayedNote}</p>{/if}
        {#if error}<ErrorLine {error} />{/if}
      </section>
    {:else if credentialRequest}
      <div class="ask-credential" inert={!!ended} data-review-card data-review-ask="credential" data-review-key-request class:ask--alone={!embedded}>
        <KeyRequestCard request={credentialRequest} requester={`From ${linkLabels(item.title)}`} onanswer={onAnswered} />
      </div>
    {:else if connectionCard}
      <div class="ask-credential" inert={!!ended} data-review-card class:ask--alone={!embedded}>
        <ConnectionCard card={connectionCard} requester={`From ${linkLabels(item.title)}`} onanswer={onAnswered} />
      </div>
    {:else if error}
      <ErrorLine {error} />
      <div class="ask-actions"><Button variant="secondary" onclick={() => void load()}>Retry</Button></div>
    {:else}
      <p class="ask-note" data-review-ask-unshown>{from[0].toUpperCase() + from.slice(1)} needs your input. Open the conversation to see what it asks.</p>
    {/if}
  </SkeletonRegion>
  {#if ended}<ReviewEndedLine words="This no longer waits for you." {ended} />{/if}
  {#if !embedded}{@render footer?.()}{/if}
</div>

<style>
  .ask { padding:var(--page-card-pad); background:var(--page-card-fill); box-shadow:var(--page-card-lift); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); }
  .ask:not(.ask--alone), .ask-credential:not(.ask--alone) { margin-bottom:var(--space-3); }
  .ask-credential:not(.ask--alone) { margin-top:var(--space-4); }
  :global(.review-page-head + [data-deck-part]) .ask-credential { margin-top:0; }
  :global([data-deck-part]:not([data-deck-leaving]) + [data-deck-part]) .ask { margin-top:var(--space-3); }
  .ask-line { display:flex; align-items:center; flex-wrap:wrap; min-height:20px; color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; }
  h2 { margin:0; font:inherit; letter-spacing:0; color:inherit; }
  /* The question fills the card, as the proposal text does (owner's choice). */
  .ask-lead { margin:var(--space-2) 0 0; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); overflow-wrap:anywhere; }
  .ask-header { margin-top:var(--space-4); color:var(--tone-tertiary); font-size:var(--type-small); }
  .ask-question + .ask-question { margin-top:var(--space-4); }
  .ask-detail { margin:var(--space-3) 0 0; max-height:calc(var(--type-xs) * 12); overflow:auto; color:var(--tone-secondary); font-family:var(--font-mono); font-size:var(--type-xs); white-space:pre-wrap; overflow-wrap:anywhere; }
  .ask-from-app { margin:var(--space-3) 0 0; color:var(--tone-primary); font-size:var(--type-small); }
  .ask-choices { display:grid; gap:var(--space-1); margin-top:var(--space-4); }
  .ask-choice { display:flex; align-items:center; gap:var(--space-3); width:100%; background:transparent; border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-sm); color:var(--accent-text); cursor:pointer; font:inherit; font-size:var(--type-sm); padding:var(--space-2) var(--space-3); text-align:start; }
  .ask-choice:hover:not(:disabled), .ask-choice:focus-visible { border-color:var(--accent-bright); }
  .ask-choice[aria-pressed="true"] { border-color:var(--accent-bright); background:var(--accent-surface); }
  .ask-choice:disabled { cursor:default; opacity:.7; }
  .ask-choice-text { flex:1; min-width:0; display:grid; gap:2px; overflow-wrap:anywhere; }
  .ask-choice-description { color:var(--tone-secondary); font-size:var(--type-xs); }
  .ask-number { flex:none; min-width:var(--space-4); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-sm); color:var(--accent-bright); font-family:var(--font-mono); font-size:var(--type-xs); font-variant-numeric:tabular-nums; padding:0 var(--space-1); text-align:center; }
  .ask-own-words { margin-top:var(--space-3); }
  .ask-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--space-2); margin-top:var(--space-5); }
  .ask-note { margin:var(--space-3) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
</style>
