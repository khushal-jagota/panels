<script lang="ts">
  import type {
    UserInputAnswers,
    UserInputAttachment,
    UserInputQuestion
  } from "../../lib/conversation/wire";
  import {
    completeUserInputAnswers,
    declineLosesAnswer,
    savedAnswerFiles,
    filesRefusedNote,
    pendingAnswerAttachments,
    rememberUserInputDraft, recallUserInputDraft, finishUserInputDraft, initialUserInputDraft,
    emptyUserInputDraft,
    toggleUserInputChoice,
    userInputOptionForKey,
    userInputAnswerFor,
    withOwnAnswer,
    type UserInputDraft
  } from "../../lib/conversation/userInput";
  import type { Snippet } from "svelte";
  import { onDestroy, untrack } from "svelte";
  import DraftComposer from "./DraftComposer.svelte";
  import { releasePendingImages, type PendingConversationImage } from "../../lib/conversation/pendingImages";
  import type { PendingAttachment, UploadDestination } from "../../lib/conversation/videoUploads/contracts";
  import { clearAttachmentDraft, openAttachmentDraft, restoredPendingUploads } from "../../lib/conversation/videoUploads/uploads";
  import type { PendingConversationFile } from "../../lib/conversation/pendingFiles";
  import AskShell from "./AskShell.svelte";
  import AskOptionContent from "./AskOptionContent.svelte";
  import DeclineConfirm from "./DeclineConfirm.svelte";

  let {
    request,
    uploadDestination,
    messageKey,
    busy = false,
    answerAvailable = true,
    note = null,
    framed = true,
    replyStrip,
    onStop,
    canDecline = false,
    onDecline,
    declineReady = true,
    borrowedFiles,
    commitReady = $bindable(false),
    ownAnswer = null,
    ownAttachments = [],
    onQuestionDraftChange,
    acceptsOwnAnswer = $bindable(false),
    activeQuestionId = $bindable(null),
    onOwnAnswerUsed,
    onWriteOwnAnswer,
    onSubmit
  }: {
    uploadDestination: UploadDestination;
    messageKey: string;
    request: { requestId: string; questions: readonly UserInputQuestion[] };
    busy?: boolean;
    answerAvailable?: boolean;
    note?: string | null;
    /** Whether it draws its own raised plane (the composer gives up its own for it). */
    framed?: boolean;
    /** The composer's one-line reply, under the answers. */
    replyStrip?: Snippet;
    /** Ends the turn that waits on these questions, from the header's "Stop turn". */
    onStop?: () => void;
    /** Whether the backend can take a decline of the whole request. When true, a Decline button
     *  shows beside the answers. Declining is not stopping: the turn runs on. */
    canDecline?: boolean;
    /** Declines the whole request. Returns whether the decline went through. */
    onDecline?: () => Promise<boolean> | boolean | void;
    /** False while a voice take is under way. Its words must land before a decline settles. */
    declineReady?: boolean;
    /** The files of the unsent message that this question borrowed the composer from. */
    borrowedFiles?: () => readonly PendingAttachment[];
    /** v10 (4): no confirm pill. A row is the action; only a question where several answers
     *  may be chosen waits for the composer's send (commit()), and commitReady says it can. */
    commitReady?: boolean;
    /** The words in the composer, when the composer is where an own answer is written (it is
     *  docked right under the question). Null: the panel draws its own field for them. */
    ownAnswer?: string | null;
    ownAttachments?: UserInputAttachment[];
    onQuestionDraftChange?: (questionId: string, text: string, attachments: UserInputAttachment[], preservePendingUploads?: boolean) => void;
    /** Whether the question on screen takes an own answer, for the composer to say so. */
    acceptsOwnAnswer?: boolean;
    activeQuestionId?: string | null;
    /** The answer went through, so the composer can let go of what it sent and give back
     *  the rest of the follow-up it held. */
    onOwnAnswerUsed?: (requestId: string, questions: readonly UserInputQuestion[], answers: UserInputAnswers) => void;
    /** The person chose "Something else": the composer takes the cursor. */
    onWriteOwnAnswer?: () => void;
    onSubmit?: (answers: UserInputAnswers) => Promise<boolean> | boolean | void;
  } = $props();

  let step = $state(0);
  let draft = $state<UserInputDraft>(emptyUserInputDraft());
  let inheritedText: string | undefined;
  let rememberedRequestId = $state("");
  let rememberedConversationId = $state("");
  let answerConversationId = $derived(uploadDestination.expected_conversation_id ?? uploadDestination.id);
  let attachmentDrafts = $state<Record<string, UserInputAttachment[]>>({});
  let standaloneDrafts = $state<Record<string, { images: PendingConversationImage[]; files: PendingConversationFile[]; uploads: PendingAttachment[]; busy: boolean }>>(untrack(() => Object.fromEntries(request.questions.map((each) => [each.question_id, { images: [], files: [], uploads: [], busy: false }]))));
  let submitting = $state(false);
  let declining = $state(false);
  let declineConfirm = $state<DeclineConfirm | null>(null);
  let completedRequest = $state(false);
  /** An answer or decline is on its way, or went through: nothing here changes the draft until it is
   *  refused or another request comes. */
  let locked = $derived(busy || submitting || declining || completedRequest);
  function releaseStandalone(): void {
    for (const entry of Object.values(standaloneDrafts)) releasePendingImages(entry.images);
    standaloneDrafts = {};
  }
  onDestroy(releaseStandalone);
  const uid = $props.id();

  $effect(() => {
    if (request.requestId === rememberedRequestId && answerConversationId === rememberedConversationId) return;
    rememberedRequestId = request.requestId;
    rememberedConversationId = answerConversationId;
    completedRequest = false;
    const saved = untrack(() => recallUserInputDraft(answerConversationId, request));
    const initial = untrack(() => initialUserInputDraft(request, saved, ownAnswer, ownAttachments));
    inheritedText = initial.inheritedText;
    step = initial.step;
    draft = initial.draft;
    attachmentDrafts = initial.attachmentsByQuestion;
    releaseStandalone();
    standaloneDrafts = Object.fromEntries(request.questions.map((each) => [each.question_id, { images: [], files: [], uploads: ownAnswer === null ? openAttachmentDraft(`answer:${uploadDestination.id}:${request.requestId}:${each.question_id}`, restoredPendingUploads(attachmentDrafts[each.question_id] ?? [], uploadDestination)) : [], busy: false }]));
    const selected = request.questions[step];
    if (saved && selected && ownAnswer !== null) untrack(() => onQuestionDraftChange?.(selected.question_id, draft.other[selected.question_id] ?? "", attachmentDrafts[selected.question_id] ?? [], true));
  });
  /** Where the arrow keys are among the rows. v10 (4): nothing is pre-highlighted; a row
   *  lights only under the pointer or keyboard focus. */
  let focusedOption = $state(-1);
  $effect(() => { step; request.requestId; focusedOption = -1; });

  let question = $derived(request.questions[step]);
  let effectiveDraft = $derived(question && ownAnswer !== null && question.allow_other ? withOwnAnswer(draft, question, ownAnswer) : draft);
  let currentAnswers = $derived(
    question === undefined ? [] : userInputAnswerFor(effectiveDraft, question)
  );
  let allAttachments = $derived(ownAnswer !== null
    ? { ...attachmentDrafts, ...(question?.allow_other ? { [question.question_id]: ownAttachments } : {}) }
    : Object.fromEntries(Object.entries(standaloneDrafts).map(([id, entry]) => [id, pendingAnswerAttachments(entry.images, entry.files, entry.uploads)])));
  $effect(() => {
    const requestId = request.requestId;
    const position = step;
    const currentDraft = effectiveDraft;
    const attached = allAttachments;
    if (rememberedRequestId === requestId && rememberedConversationId === answerConversationId && !completedRequest) untrack(() => rememberUserInputDraft(answerConversationId, { requestId, inheritedText, step: position, draft: currentDraft, attachmentsByQuestion: attached }));
  });
  let currentAttachments = $derived(question ? allAttachments[question.question_id] ?? [] : []);
  let readingAttachments = $derived(Object.values(standaloneDrafts).some((entry) => entry.busy));
  let chosenSomething = $derived(currentAnswers.length > 0);
  // Once the answer went, the box holds the follow-up again.
  let filesNote = $derived(completedRequest ? null : filesRefusedNote(question ? [question] : [], allAttachments));
  let canContinue = $derived(filesNote === null && (chosenSomething || Boolean(question?.allow_other && currentAttachments.length)));
  let declineSubject = $derived(`${answerConversationId}:${request.requestId}`);
  let isLast = $derived(step === request.questions.length - 1);
  let optionsElement = $state<HTMLDivElement | null>(null);
  let composerAnswers = $derived(ownAnswer !== null);

  $effect(() => { acceptsOwnAnswer = question?.allow_other === true; activeQuestionId = question?.question_id ?? null; });

  function captureCurrent(): void {
    if (!question) return;
    if (ownAnswer !== null && question.allow_other) draft = withOwnAnswer(draft, question, ownAnswer);
    attachmentDrafts = { ...attachmentDrafts, [question.question_id]: [...currentAttachments] };
  }

  function selectStep(next: number): void {
    step = next;
    const target = request.questions[next];
    if (target && composerAnswers) onQuestionDraftChange?.(target.question_id, draft.other[target.question_id] ?? "", attachmentDrafts[target.question_id] ?? []);
  }

  /** Captures this question's draft before a pager move or a backend answer. */
  export function answerWith(words: string, attached: UserInputAttachment[] = ownAttachments): boolean {
    if (!question || !question.allow_other || locked || !answerAvailable || filesNote !== null || (!words.trim() && !attached.length)) return false;
    draft = withOwnAnswer(draft, question, words);
    attachmentDrafts = { ...attachmentDrafts, [question.question_id]: [...attached] };
    void continueOrSubmit();
    return true;
  }

  // v10 (4): no row takes focus on its own (it would light it); numbers and arrows work at once.

  /** 1–9 choose an answer, as a permission ask's question does. Typing a number into a
   *  field means the number. */
  function onWindowKeydown(event: KeyboardEvent): void {
    if (question === undefined || locked || readingAttachments || !answerAvailable) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable)) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && question.options.length > 0) {
      event.preventDefault();
      const count = question.options.length;
      focusedOption = focusedOption < 0
        ? (event.key === "ArrowDown" ? 0 : count - 1)
        : (focusedOption + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
      optionsElement?.querySelectorAll<HTMLButtonElement>("[data-user-input-option]")[focusedOption]?.focus({ preventScroll: true });
      return;
    }
    const option = userInputOptionForKey(question, event.key);
    if (option === null) return;
    event.preventDefault();
    choose(option);
  }

  /** v10 (4): a row is the action. Choosing one answers this question and moves to the next;
   *  the last choice sends all answers. Where several may be chosen, a row toggles and the
   *  composer's send goes on (commit()). */
  function choose(option: string): void {
    if (question === undefined || locked || readingAttachments || !answerAvailable) return;
    captureCurrent();
    const at = question.options.findIndex((each) => each.label === option);
    if (at >= 0) focusedOption = at;
    if (question.multi_select) {
      draft = toggleUserInputChoice(draft, question, option);
      return;
    }
    draft = {
      selected: { ...draft.selected, [question.question_id]: [option] },
      other: { ...draft.other, [question.question_id]: "" }
    };
    // A listed choice sends only the choice. On a question that takes typed answers it
    // replaces the typed words and the files; the composer gives back the follow-up it held.
    // A question with listed answers only takes neither, so the composer is left alone.
    if (question.allow_other) {
      attachmentDrafts = { ...attachmentDrafts, [question.question_id]: [] };
      if (composerAnswers) onQuestionDraftChange?.(question.question_id, "", []);
    }
    void continueOrSubmit();
  }

  $effect(() => {
    commitReady = question !== undefined && canContinue && !locked && !readingAttachments && answerAvailable;
  });

  /** Goes on with the answers chosen so far (a several-answer question): the composer's send. */
  export function commit(): void { if (locked) return; captureCurrent(); void continueOrSubmit(); }

  let canDeclineNow = $derived(!locked && declineReady && answerAvailable);
  function wouldLoseAnswer(): boolean {
    const files = [...Object.values(allAttachments).flat(), ...Object.values(standaloneDrafts).flatMap((entry) => entry.uploads),
      ...savedAnswerFiles(messageKey, answerConversationId, request)];
    return declineLosesAnswer(request.questions, effectiveDraft, files, { words: inheritedText, files: borrowedFiles?.() ?? [] });
  }

  /** Declines the whole request. Not a Stop: the turn runs on and the backend hears the decline. */
  async function decline(): Promise<void> {
    if (!onDecline || !canDeclineNow) return;
    if (wouldLoseAnswer()) {
      const asked = declineSubject;
      if (!await declineConfirm?.ask() || declineSubject !== asked || !canDecline || !canDeclineNow) return;
    }
    declining = true;
    const letGo = holdRequestDrafts();
    try {
      // No answer went out, so the message this question borrowed stays in the box.
      if (await onDecline() === true) letGo({});
    } finally { declining = false; }
  }

  /** Remembers whose drafts these are before an answer or decline goes out, because the screen can
   *  move to another request meanwhile. Call the result once the request took it. */
  function holdRequestDrafts(): (answers: UserInputAnswers) => void {
    const { requestId, questions } = request;
    const conversationId = answerConversationId;
    const key = messageKey;
    const destinationId = uploadDestination.id;
    const releaseComposer = onOwnAnswerUsed;
    return (answers) => {
      finishUserInputDraft(conversationId, { requestId, questions }, answers, key);
      if (answerConversationId !== conversationId) return;
      // The composer knows whether this question is still on screen, and clears only what was sent.
      releaseComposer?.(requestId, questions, answers);
      if (request != null && request.requestId !== requestId) return;
      completedRequest = true;
      for (const each of questions) clearAttachmentDraft(`answer:${destinationId}:${requestId}:${each.question_id}`);
      releaseStandalone();
      attachmentDrafts = {};
    };
  }

  function writeOther(value: string): void {
    if (question === undefined || locked || readingAttachments || !answerAvailable) return;
    draft = {
      selected: question.multi_select
        ? draft.selected
        : { ...draft.selected, [question.question_id]: [] },
      other: { ...draft.other, [question.question_id]: value }
    };
  }

  async function continueOrSubmit(): Promise<void> {
    if (question === undefined || locked || readingAttachments || !answerAvailable) return;
    const given = userInputAnswerFor(draft, question);
    if (!given.length && !(question.allow_other && attachmentDrafts[question.question_id]?.length)) return;
    if (!isLast) { selectStep(step + 1); return; }
    const attachments = composerAnswers ? attachmentDrafts : allAttachments;
    const answers = completeUserInputAnswers(draft, request.questions, attachments);
    if (answers !== null) {
      const letGo = holdRequestDrafts();
      submitting = true;
      try {
        if (await onSubmit?.(answers) === true) letGo(answers);
      } finally { submitting = false; }
      return;
    }
    // Back to the first question that still needs the person: no answer yet, or files it cannot take.
    const open = request.questions.findIndex((each) => {
      const hasFiles = Boolean(attachments[each.question_id]?.length);
      return each.text_only && hasFiles || userInputAnswerFor(draft, each).length === 0 && !(each.allow_other && hasFiles);
    });
    if (open >= 0) selectStep(open);
  }

  /** v13 (5): the pager's forward arrow moves to the next question (answered or not); it is
   *  unavailable only on the last one. Back is unavailable only on the first. */
  function goForward(): void {
    if (locked || readingAttachments || isLast) return;
    captureCurrent();
    selectStep(step + 1);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet position()}
  <!-- v4.1: no category label; the pager alone, "1 of 2 ‹ ›". -->
  {#if request.questions.length > 1}
    <span class="count">{step + 1} of {request.questions.length}</span>
    <button type="button" class="cv-icon-button cv-icon-button--small" data-user-input-back
      aria-label="Previous question" title="Previous question" disabled={locked || readingAttachments || step === 0}
      onclick={() => { captureCurrent(); selectStep(step - 1); }}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 4-4 4 4 4" /></svg></button>
    <button type="button" class="cv-icon-button cv-icon-button--small" data-user-input-forward
      aria-label="Next question" title="Next question" disabled={locked || readingAttachments || isLast}
      onclick={goForward}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg></button>
  {/if}
{/snippet}

{#snippet declineAction()}
  <button type="button" class="decline" data-user-input-decline
    disabled={!canDeclineNow}
    onclick={() => void decline()}>Decline</button>
{/snippet}

{#if question}
  <AskShell
    kind="question"
    eyebrow="Needs User answer"
    context={position}
    title={question.question}
    titleId={`${uid}-question`}
    description={question.multi_select ? "Choose all that apply." : null}
    {framed}
    {replyStrip}
    {onStop}
    stopDisabled={busy}
    footerStart={canDecline && onDecline ? declineAction : undefined}
    data-user-input-panel
    data-user-input-request-id={request.requestId}
    aria-label="Questions"
  >
    <div
      class="cv-ask-rows options"
      role="group"
      aria-labelledby={`${uid}-question`}
      bind:this={optionsElement}
    >
      {#each question.options as option, index (option.label)}
        {@const selected = (draft.selected[question.question_id] ?? []).includes(option.label)}
        <button
          type="button"
          class="cv-ask-row"
          class:is-selected={selected}
          data-user-input-option={option.label}
          aria-pressed={selected}
          aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
          disabled={locked || readingAttachments || !answerAvailable}
          onclick={() => choose(option.label)}
          onfocus={() => (focusedOption = index)}
        >
          <AskOptionContent label={option.label} description={option.description}
            digit={index < 9 ? index + 1 : null} {selected} />
        </button>
      {/each}
    </div>

    {#if question.allow_other && !composerAnswers}
      {@const attachmentDraft = standaloneDrafts[question.question_id]}
      {#if attachmentDraft}
      <div class="other">
        <DraftComposer
          draftKey={`answer:${uploadDestination.id}:${request.requestId}:${question.question_id}`} {uploadDestination}
          bind:uploads={attachmentDraft.uploads}
          bind:images={attachmentDraft.images}
          bind:files={attachmentDraft.files}
          bind:intakeBusy={attachmentDraft.busy}
          bind:value={() => draft.other[question.question_id] ?? "", writeOther}
          placeholder="Something else…" label="Other answer" inputAttributes={{ "data-user-input-other": "" }}
          disabled={locked || !answerAvailable}
          onsubmit={() => { captureCurrent(); void continueOrSubmit(); }}
          send={{ label: "Send answer", ready: canContinue, sending: submitting, disabled: !canContinue || locked || !answerAvailable, onclick: () => { captureCurrent(); void continueOrSubmit(); } }} />
      </div>
      {/if}
    {:else if !question.allow_other}
      <p class="note" data-composer-attachment-unavailable>This question only accepts the listed choices. Answer with a listed choice, then attach files in a message.</p>
    {/if}

    {#if filesNote}<p class="note" role="alert" data-user-input-files-refused>{filesNote}</p>{/if}
    {#if note}<p class="note" role="alert">{note}</p>{/if}
  </AskShell>
  {#if canDecline && onDecline}<DeclineConfirm bind:this={declineConfirm} subject={declineSubject} />{/if}
{:else}
  <AskShell
    kind="question"
    eyebrow="Needs User answer"
    title="This question request contained no questions."
    {framed}
    {replyStrip}
    data-user-input-panel
    data-user-input-request-id={request.requestId}
    aria-label="Questions"
  />
{/if}

<style>
  .count { flex: none; }
  .options { max-height: 360px; overflow: auto; }
  /* The field: a canvas well inside the raised ask, with a pen where the key would be. */
  .other { margin-block-start: var(--cv-s2); }
  .note { margin: var(--cv-s3) 0 0; color: var(--cv-danger); font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font); }
  /* Decline: a quiet secondary pill in the footer, distinct from the answer rows and from Stop. */
  .decline {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--cv-r-pill);
    background: var(--cv-control);
    color: var(--cv-ink);
    font: var(--cv-weight-label) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .decline:hover:not(:disabled) { background: var(--cv-control-hover); }
  .decline:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: 1px; }
  .decline:disabled { cursor: default; color: var(--cv-disabled-ink); }
</style>
