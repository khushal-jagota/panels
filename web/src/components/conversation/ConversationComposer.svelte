<script lang="ts">
  import { messageNotDelivered } from "../../lib/conversation/transcript";
  /** The one place text goes in, and the one place a change to the run rides out on.
   *
   * What is typed here is this component's own and nothing arriving from the server ever
   * touches it. A model or effort picked here changes nothing until the next message
   * carries it; closing the picker without sending leaves the conversation exactly as it
   * was. When an ask is waiting the whole box gives way to it, because until it is
   * answered there is nothing else this composer could usefully do.
   *
   * Pressing Enter puts the current draft into the conversation and leaves the box open
   * for the next message. Uploads can keep running after the draft leaves the box.
   * Edit can take back the outgoing text and attachments when the next draft is empty.
   *
   * Writing a catalog token starts the message with slash, dollar, or at. While the cursor
   * is still inside that first word the eligible catalog entries are offered under it.
   * Choosing one inserts its exact text. The message still goes as ordinary text.
   */
  import ReplyTiles from "../ReplyTiles.svelte";
  import { replyAnswers, shownAnswers } from "../../lib/replyAnswers.svelte";
  import { noteWithAnswers } from "../../lib/htmlAnswers";
  import { setContext, onMount, tick, type Snippet } from "svelte";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { attachmentUploadAdapter } from "../../lib/conversation/attachmentUploads/adapter";
  import { finishEarlierEdit, savedEdit, saveDraft, flushDrafts } from "../../lib/outbox/drafts";
  import { secureEdit, withdrawEdit, type HeldEdit } from "../../lib/conversation/sentMessages/heldEdit";
  import { messageUploads } from "../../lib/conversation/sentMessages/parts";
  import { mintSentMessageId } from "../../lib/conversation/outgoing";
  import type { SentMessageLedger } from "../../lib/conversation/sentMessages/ledger.svelte";
  import type { SentMessage } from "../../lib/conversation/sentMessages/fate";
  import { SELECT_THE_FILE_AGAIN_NOTE } from "../../lib/conversation/sentMessages/ledger.svelte";
  import { attachmentTransfersFor, pendingUploadsAsPieces, liveAttachmentDrafts, openAttachmentDraft, publishAttachmentDraft, removeDraftUploads, restoredPendingUploads, sameUpload, withMissingUploads } from "../../lib/conversation/attachmentUploads/uploads";
  import { rememberSentAttachments } from "../../lib/conversation/localSentMedia";
  import type { PendingAttachment, UploadDestination, ComposerSendContext } from "../../lib/conversation/attachmentUploads/contracts";
  import { editUploads, importMessageFiles, resumeDraftUploads } from "../../lib/conversation/attachmentUploads/messageDraft";
  import { recallDraftUploads } from "../../lib/conversation/attachmentUploads/localSends";

  import { catalogEntriesForTrigger, catalogEntriesMatching } from "./composer/catalog";
  import Composer from "./Composer.svelte";
  import ComposerCatalogMenu from "./ComposerCatalogMenu.svelte";
  import SystemLine from "./SystemLine.svelte";
  import { byteSizeText } from "../../lib/byteSize";
  import ComposerRunControls from "./composer/ComposerRunControls.svelte";
  import PermissionAskCard from "./PermissionAskCard.svelte";
  import UserInputQuestionPanel from "./UserInputQuestionPanel.svelte";
  import {
    beginComposerSend,
    restoreRefusedComposerSend,
    type ComposerDraft,
    type ComposerSendAttempt
  } from "./composer/draftTransaction";
  import { untrack } from "svelte";
  import { recoverChatDraft } from "../../lib/review/lateDrafts";
  import { textDraft } from "../../lib/conversation/composerDraft";
  import { startedFromSaved } from "../../lib/phone/savedStart";
  import {
    applyComposerRunSelectionIntent,
    composerPlaceholderFor,
    resolveComposerRunControls
  } from "../../lib/conversation/runControls/logic/runSelection";
  import type {
    ComposerRunControlIntents,
    ComposerRunControlsInput,
    ComposerRunSelection,
    ComposerRunSelectionIntent
  } from "../../lib/conversation/runControls/contracts";
  import type { ConversationSendOutcome, RunSelection, RunValues } from "../../lib/conversation/composer";
  import { askShape } from "../../lib/conversation/composer";
  import { userInputUploadDraftKey } from "../../lib/conversation/userInput";
  import { catalogTokenAtMessageStart } from "../../lib/conversation/composerCatalog";
  import { voiceNoteInBox } from "../../lib/conversation/voiceNotes.svelte";
  import type {
    ComposerCatalogEntry,
    BackendModel,
    BackendSnapshot,
    ConversationBackendKey,
    PermissionAskOption,
    PromptDeliveryMode,
    SentMessagePiece,
    UserInputAnswers,
    UserInputAttachment,
    UserInputQuestion
  } from "../../lib/conversation/wire";

  let {
    conversationId = null,
    draftKey,
    uploadDestination = null,
    sentMessages = null,
    preparePlacement,
    backendKey = null,
    accountId = null,
    runsOnFirstAccount = false,
    onSaveAccount,
    conversationExists = false,
    running = false,
    animateAskEntrance = false,
    ask = null,
    userInput = null,
    askNote = null,
    userInputNote = null,
    permissionAvailable = true,
    userInputAvailable = true,
    current = { backendKey: null, model: null, reasoningEffort: null },
    readError = null,
    onRetryModelChoices,
    onPreviewRunSelection,
    worker = true,
    models = [],
    backends = $bindable([]),
    effortOptions = [],
    composerCatalog = [],
    startsOnModel = null,
    startsOnReasoningEffort = null,
    supportsSteer = false,
    fateNote = null,
    errorNote = null,
    undeliveredReason = null,
    placeholder = "Write a message…",
    disabled = false,
    sendAvailable = true,
    showRunPicker = true,
    queue,
    onSend,
    onStop,
    onAnswer,
    onSubmitUserInput,
    onDeclineUserInput,
    onCancelTurn,
    onDiscardHeldPrompt,
    onPromoteHeldPrompt,
    onStopDrawingHeldPrompt,
    onSendHeldPromptAgain,
    onFieldChosen
  }: {
    conversationId?: string | null;
    draftKey: string;
    uploadDestination?: UploadDestination | null;
    /** The destination's sent-message ledger. A send with files, or one behind a send still
     *  in this tab, waits there and goes in order. */
    sentMessages?: SentMessageLedger | null;
    /** A valid message left the draft. Opens a closed conversation before any upload settles. */
    preparePlacement?: (messageId: string) => () => void;
    backendKey?: ConversationBackendKey | null;
    accountId?: string | null;
    runsOnFirstAccount?: boolean;
    onSaveAccount?: (accountId: string, model: string, effort: string | null) => void;
    /** Whether there is a conversation yet. It is what fixes the backend: one that exists
     *  has a live process behind it and cannot be moved to another. */
    conversationExists?: boolean;
    running?: boolean;
    animateAskEntrance?: boolean;
    ask?: {
      askId: string;
      title: string;
      detail: string | null;
      options: readonly PermissionAskOption[];
    } | null;
    userInput?: {
      requestId: string;
      canDecline?: boolean;
      questions: readonly UserInputQuestion[];
    } | null;
    askNote?: string | null;
    userInputNote?: string | null;
    permissionAvailable?: boolean;
    userInputAvailable?: boolean;
    current?: RunValues;
    readError?: string | null;
    onRetryModelChoices?: () => Promise<void>;
    onPreviewRunSelection?: (selection: RunSelection | null) => void;
    worker?: boolean;
    models?: readonly BackendModel[];
    backends?: readonly BackendSnapshot[];
    effortOptions?: readonly string[];
    composerCatalog?: readonly ComposerCatalogEntry[];
    /** What a conversation started from here would run on, before there is one: the
     *  owner's own values, resolved by the same code that will create it. They are what
     *  the selectors show with nothing picked, and neither is ever offered as an option.
     *  The model rides out with the message that creates the conversation, because a
     *  conversation is created on a model somebody can name; the effort does not, because
     *  a model that takes none is a real answer and an untouched control has not given one. */
    startsOnModel?: string | null;
    startsOnReasoningEffort?: string | null;
    supportsSteer?: boolean;
    fateNote?: string | null;
    errorNote?: string | null;
    undeliveredReason?: string | null;
    placeholder?: string;
    disabled?: boolean;
    sendAvailable?: boolean;
    showRunPicker?: boolean;
    queue?: Snippet;
    onSend: (
      content: SentMessagePiece[],
      mode: PromptDeliveryMode,
      runSelection: RunSelection | null,
      context?: ComposerSendContext
    ) => Promise<ConversationSendOutcome>;
    onStop?: () => void;
    onAnswer?: (optionId: string) => void;
    onSubmitUserInput?: (answers: UserInputAnswers) => Promise<boolean> | boolean | void;
    onDeclineUserInput?: () => Promise<boolean> | boolean | void;
    onCancelTurn?: () => void;
    onDiscardHeldPrompt?: (heldPromptId: string, operationId?: string, origin?: string) => Promise<boolean | void> | void;
    onPromoteHeldPrompt?: (
      heldPromptId: string,
      mode: "send_now" | "steer"
    ) => Promise<void> | void;
    onStopDrawingHeldPrompt?: (senderMessageId: string) => Promise<void> | void;
    onSendHeldPromptAgain?: (senderMessageId: string) => Promise<void> | void;
    /** The person put the cursor in the field: focused it, or pressed it or the box around
     *  it. Focus the composer hands back after one of its own controls is not this. */
    onFieldChosen?: () => void;
  } = $props();

  // The field doubles as a typed answer. Keep those words out of the message
  // draft so Review can show a question and a reply side by side.
  let messageDraft = $derived(textDraft(draftKey));
  let answer = $state.raw<{ requestId: string; text: string } | null>(null);
  let answeredRequestId = $state<string | null>(null);
  let activeQuestionId = $state<string | null>(null);
  let typingAnswer = $derived(userInput && userInput.requestId !== answeredRequestId
    && !listedAnswersOnly(userInput.questions, activeQuestionId));
  let text = $derived(typingAnswer && answer && answer.requestId === userInput?.requestId
    ? answer.text : messageDraft.text);
  function setText(value: string): void {
    if (typingAnswer && userInput) answer = { requestId: userInput.requestId, text: value };
    else messageDraft.text = value;
  }
  let deliveryMode = $state<PromptDeliveryMode>("steer");
  let runSelection = $state<ComposerRunSelection>(null);
  let runSelectionDraftKey = untrack(() => draftKey);
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => runSelectionDraftKey)) return;
    runSelectionDraftKey = key;
    answer = null;
    saving = false;
    lastSubmitted = null;
    runSelection = null;
  });
  let inputElement = $state<HTMLTextAreaElement | null>(null);
  let saving = $state(false);
  let savingText = false;
  let lastSubmitted: string | null = null;
  /** Where the cursor is in the box, read back from it after anything that can have moved
   *  it. Which command is being written is a question about where the cursor is, and the
   *  text alone cannot answer it. */
  let cursorAt = $state(0);
  /** Whether the box has the cursor at all. Where it is is only a question while it is in
   *  here, so a person who has gone to read the thread is not writing a command and the
   *  menu is not floating over what they went to read. */
  let theCursorIsInTheBox = $state(false);
  let menuWasDismissed = $state(false);
  let activeCatalogEntryIndex = $state(0);
  let restoredSendContext: ComposerSendContext | null = null;
  let destination = $derived(uploadDestination ?? { kind: "conversation" as const, id: conversationId ?? "", expected_conversation_id: conversationId });
  let answerKey = $state<string | null>(null);
  let fileKey = $derived(typingAnswer && answer?.requestId === userInput?.requestId && answerKey ? answerKey : draftKey);
  let pendingUploads = $derived(liveAttachmentDrafts.get(fileKey) ?? untrack(() => openAttachmentDraft(fileKey)));
  let transfers = $derived.by(() => {
    const key = fileKey;
    return untrack(() => attachmentTransfersFor(key, attachmentUploadAdapter));
  });
  function nextUploadId() {
    return Math.max(0, ...pendingUploads.map(upload => upload.id)) + 1;
  }
  let attachments = $derived(pendingUploads);
  $effect(() => {
    const key = draftKey;
    void recoverChatDraft(key).catch(error => {
      if (!destroyed && key === draftKey) intakeError = error.message;
    });
  });
  $effect(() => {
    const key = draftKey;
    const target = destination;
    const id = key === "owner:chief" ? key : conversationId;
    untrack(() => {
      if (id) void importMessageFiles(key, target, id).catch(error => {
        if (!destroyed && key === draftKey) intakeError = error.message;
      });
    });
  });
  $effect.pre(() => {
    draftKey;
    restoredSendContext = null;
  });
  $effect(() => {
    const files = pendingUploads;
    const owner = transfers;
    untrack(() => {
      owner.restore(files);
      for (const file of files) if (file.phase === "validating") void owner.validate(file);
    });
  });
  let intakeError = $state<string | null>(null);
  let intakeTail: Promise<void> = Promise.resolve();
  let attachmentIntakesInFlight = $state(0);
  /** Changes only when the person composes something new. A refusal may restore its
   *  snapshot only while this is still the revision that was sent. */
  let compositionRevision = 0;
  let destroyed = false;

  const voice = voiceNoteInBox(() => draftKey, {
    get text() { return text; },
    set text(words) { void landSpokenWords(words); }
  });

  let takenOver = $derived(ask !== null || userInput !== null);
  let panelTakesTheBox = $derived(userInput !== null || ask !== null);
  let questionPanel = $state<{ answerWith: (words: string, attached?: UserInputAttachment[]) => boolean; commit: () => void } | null>(null);
  /** v10 (4): asks have no confirm pill: each option row is the action. The free-text well
   *  keeps its own round send. Only a question that takes several answers waits for that
   *  send to go on once something is chosen (questionCommitReady). */
  let questionCommitReady = $state(false);
  let questionTakesOwnAnswer = $state(false);
  let questionAttachments = $derived(pendingUploadsAsPieces(pendingUploads));
  // Only an answer waits for its files. A follow-up's file still on its way holds no listed answer.
  let questionUploadBusy = $derived(userInput !== null && questionTakesOwnAnswer && pendingUploads.some((attachment) => attachment.phase !== "ready"));
  let questionForbidsAttachments = $derived(userInput !== null && !questionTakesOwnAnswer);

  /** The question under which the person tried to add a file that it cannot take. */
  let filesRefusedBy = $state<string | null>(null);
  let shownQuestion = $derived(userInput === null ? null : `${userInput.requestId}:${activeQuestionId}`);

  function listedAnswersOnly(questions: readonly UserInputQuestion[], questionId: string | null): boolean {
    return questions.find(each => each.question_id === questionId)?.allow_other === false;
  }

  // An accepted answer clears these keys. Stop or an answer elsewhere leaves our files here.
  let previousRequest: { messageKey: string; requestId: string; keys: string[] } | null = null;
  $effect.pre(() => {
    const key = draftKey;
    const request = userInput;
    const previous = previousRequest;
    if (previous?.messageKey === key && previous.requestId !== request?.requestId) {
      untrack(() => {
        const files = previous.keys.flatMap(name => openAttachmentDraft(name));
        if (!files.length) return;
        const combined = withMissingUploads(openAttachmentDraft(key), files);
        if (publishAttachmentDraft(key, combined))
          for (const name of previous.keys) publishAttachmentDraft(name, []);
      });
    }
    const conversation = destination.expected_conversation_id ?? destination.id;
    previousRequest = request && {
      messageKey: key, requestId: request.requestId,
      keys: request.questions.map(question => userInputUploadDraftKey(key, conversation, request.requestId, question.question_id))
    };
  });

  function clearQuestionDraft(requestId: string): void {
    if (destroyed || userInput?.requestId !== requestId) return;
    answeredRequestId = requestId;
    answer = null;
    cursorAt = messageDraft.text.length;
    recordDraftChange();
  }

  function restoreQuestionDraft(questionId: string, words: string, attached: UserInputAttachment[], mode?: "fresh" | "saved" | "choice"): void {
    if (!userInput) return;
    activeQuestionId = questionId;
    const question = userInput.questions.find(each => each.question_id === questionId);
    if (!question?.allow_other) return;
    const key = userInputUploadDraftKey(draftKey, destination.expected_conversation_id ?? destination.id, userInput.requestId, questionId);
    if (mode === "choice") publishAttachmentDraft(key, []);
    else if (!liveAttachmentDrafts.has(key)) {
      const message = openAttachmentDraft(draftKey);
      const saved = recallDraftUploads(key);
      const initial = mode === "fresh" && !question.text_only ? [...message]
        : restoredPendingUploads(attached, destination, saved).map(file => message.find(other => sameUpload(other, file)) ?? file);
      publishAttachmentDraft(key, initial);
    }
    answerKey = key;
    answer = { requestId: userInput.requestId, text: words };
    cursorAt = words.length;
    recordDraftChange();
  }
  let askWaiting = $derived<"answers" | "holds" | null>(
    !panelTakesTheBox
      ? null
      : userInput !== null && questionTakesOwnAnswer
        ? "answers"
        : "holds"
  );
  /** A decline is on its way. If it is refused, the person finds the answer as they left it, so the
   *  box takes no change until then. */
  let declining = $state(false);
  // The composer stays usable under a waiting ask (owner): the ask is answered in its own
  // shell, and a message still goes as the delivery chip says.
  let inputDisabled = $derived(disabled || attachmentIntakesInFlight > 0 || saving || declining);
  async function declineQuestion(): Promise<boolean> {
    declining = true;
    try { return await onDeclineUserInput?.() === true; } finally { declining = false; }
  }
  import { driverFor, nonWorkerBackends } from "../../lib/drivers/presentation";
  const drivers = createQuery(() => queries.drivers());
  const accounts = createQuery(() => queries.agentAccounts());
  const answers = $derived(replyAnswers(userInput ? null : conversationId));
  setContext(shownAnswers, () => answers.text);
  const workerOnly = $derived(!worker && backendKey && driverFor(backendKey, drivers.data?.drivers)?.worker_only);
  let runControlsInput = $derived<ComposerRunControlsInput>({
    selection: runSelection,
    readError,
    backendKey,
    accountId,
    runsOnFirstAccount,
    removedAccounts: accounts.data?.removed_accounts,
    conversationExists,
    running,
    current,
    models: workerOnly ? [] : models,
    backends: worker ? backends : nonWorkerBackends(backends, drivers.data?.drivers),
    drivers: drivers.data?.drivers,
    effortOptions: workerOnly ? [] : effortOptions,
    startsOnModel,
    startsOnReasoningEffort,
    inputDisabled: inputDisabled || questionUploadBusy,
    hasSendableContent: sendAvailable && !answers.waits && (text.trim() !== "" || pendingUploads.length > 0 || !!answers.text),
    sendsInFlight: saving ? 1 : 0,
    deliveryMode,
    supportsSteer,
    askWaiting
  });
  let runControlsView = $derived(resolveComposerRunControls(runControlsInput));
  let shownPlaceholder = $derived(composerPlaceholderFor(askWaiting, userInput !== null
    && listedAnswersOnly(userInput.questions, activeQuestionId ?? userInput.questions[0]?.question_id ?? null)));
  $effect(() => {
    const selection = runControlsView.carriedRunSelection;
    if (onPreviewRunSelection) untrack(() => onPreviewRunSelection?.(selection));
  });
  let catalogTokenUnderway = $derived(catalogTokenAtMessageStart(text, cursorAt));
  let typedCatalogText = $derived(catalogTokenUnderway?.typedSoFar ?? null);
  let catalogMenuIsOpen = $derived(
    !inputDisabled
    && theCursorIsInTheBox
    && typedCatalogText !== null
    && !menuWasDismissed
  );
  let eligibleCatalogEntries = $derived(
    catalogEntriesForTrigger(composerCatalog, catalogTokenUnderway?.trigger ?? null)
  );
  let matchingCatalogEntries = $derived(
    catalogEntriesMatching(
      eligibleCatalogEntries,
      typedCatalogText ?? "",
      catalogTokenUnderway?.trigger ?? null
    )
  );

  $effect(() => {
    if (typedCatalogText === null) menuWasDismissed = false;
  });

  /* The menu mounts and reflows under a pointer that nobody moved, and the browser
   * reports the pointer's resting place each time. That is geometry, not a person
   * choosing a row. The composer stays mounted while the menu comes and goes, so the
   * pointer's last place is remembered here and survives every opening. */
  let pointerSpot: { x: number; y: number } | null = null;
  let pointerReallyMoved = false;

  $effect(() => {
    function trackPointer(event: MouseEvent): void {
      pointerReallyMoved =
        pointerSpot !== null && (event.clientX !== pointerSpot.x || event.clientY !== pointerSpot.y);
      pointerSpot = { x: event.clientX, y: event.clientY };
    }
    document.addEventListener("mousemove", trackPointer, { capture: true, passive: true });
    return () => document.removeEventListener("mousemove", trackPointer, true);
  });

  $effect(() => {
    matchingCatalogEntries;
    activeCatalogEntryIndex = 0;
  });



  // Catalog changes may make a pending pick meaningless. That is reconciliation, not
  // something the person composed, so applying it never advances the draft revision.
  $effect(() => {
    const normalized = runControlsView.normalizedSelection;
    if (sameRunSelection(runSelection, normalized)) return;
    runSelection = normalized;
  });

  function sameRunSelection(
    one: ComposerRunSelection,
    other: ComposerRunSelection
  ): boolean {
    if (one === null || other === null) return one === other;
    return (
      one.backendKey === other.backendKey
      && one.accountId === other.accountId
      && one.model === other.model
      && one.reasoningEffort === other.reasoningEffort
    );
  }

  /** Record one change the person made to the draft.
   *
   * Every composable value comes through here exactly once. Applying a send or a refusal
   * does not: both sides of that transaction preserve the revision they were given.
   */
  function recordDraftChange(): void {
    compositionRevision += 1;
  }

  function currentComposerDraft(): ComposerDraft {
    return {
      text,
      pendingUploads,
      runSelection,
      compositionRevision
    };
  }

  function restoreUploads(files: PendingAttachment[]): void {
    publishAttachmentDraft(draftKey, files);
    resumeDraftUploads(draftKey, files);
  }

  function applyComposerDraft(draft: ComposerDraft, pieces: readonly SentMessagePiece[]): void {
    setText(draft.text);
    const files = editUploads(draftKey, destination, pieces, [...(draft.pendingUploads ?? [])]);
    restoreUploads(files);
    // A send stored in this tab before picks were whole has no run selection.
    runSelection = draft.runSelection ?? null;
    compositionRevision = draft.compositionRevision;
  }

  function applyRunSelectionIntent(intent: ComposerRunSelectionIntent): void {
    const next = applyComposerRunSelectionIntent(runControlsInput, intent);
    const changed = !sameRunSelection(runSelection, next);
    if (changed) {
      runSelection = next;
      recordDraftChange();
    }
    if (intent.intent === "choose_model") returnFocusToTheField();
  }

  async function send(): Promise<void> {
    const approved = answers;
    await intakeTail;
    if (approved.waits || approved.text !== answers.text || questionUploadBusy) return;
    if (userInput !== null && questionPanel !== null) {
      if (questionTakesOwnAnswer && (text.trim() || questionAttachments.length)) {
        questionPanel.answerWith(text, questionAttachments);
        return;
      }
      if (questionCommitReady) { questionPanel.commit(); return; }
      return;
    }
    if (!sendAvailable || savingText) return;
    const trimmed = text.trim();
    if ((!trimmed && !approved.text && pendingUploads.length === 0) || inputDisabled) return;
    const mode = runControlsView.deliveryMode;
    const attempt = beginComposerSend(currentComposerDraft(), runControlsView.carriedRunSelection);
    const uploads = [...(attempt.draftBeforeSend.pendingUploads ?? [])];
    const sentAtUnixMilliseconds = Date.now();
    const context: ComposerSendContext = {
      messageId: mintSentMessageId(sentAtUnixMilliseconds), expectedConversationId: conversationId,
      destination: uploadDestination ? { ...uploadDestination } : undefined,
      ...restoredSendContext, queueWhilePending: mode === "queue" && running,
      sentAtUnixMilliseconds, uploads, attempt, answers: approved.request
    };
    const key = draftKey;
    const submitted = text;
    const place = preparePlacement?.(context.messageId);
    // Disabling the focused input lays out the whole thread before the browser
    // can commit a text send. Keep focus during this short write.
    const field = inputElement;
    if (uploads.length || !field) saving = true;
    else { savingText = true; field.readOnly = true; }
    try {
      // The sent message is drawn before the send answers, and it draws these files.
      rememberSentAttachments(context.messageId, uploads);
      // Only local custody releases this draft. The ledger posts in order and hears the answer.
      const content = approved.text
        ? [{piece:"text" as const, text:noteWithAnswers(trimmed, approved.text)}, ...attempt.content.filter(piece => piece.piece !== "text")]
        : [...attempt.content];
      const result = await onSend(content, mode, attempt.carriedRunSelection, context);
      if (result !== "accepted") return;
      approved.sent();
      removeDraftUploads(uploads);
      textDraft(key).clearSubmitted(submitted);
      if (destroyed || key !== draftKey) return;
      lastSubmitted = context.messageId;
      restoredSendContext = null;
      if (!userInput && compositionRevision === attempt.draftBeforeSend.compositionRevision && !text) {
        runSelection = null;
        cursorAt = 0;
      }
      intakeError = null;
      place?.();
    } finally {
      if (savingText && field) { field.readOnly = false; savingText = false; }
      if (!destroyed && key === draftKey) {
        saving = false;
        await tick();
        const active = document.activeElement;
        if (!destroyed && !inputDisabled && (active === null || active === document.body || active === inputElement)) returnFocusToTheField();
      }
    }
  }

  $effect(() => {
    const ledger = sentMessages;
    return ledger?.onFateMoved((message, before) => {
      if (message.request?.answers_page || message.request?.answers_pages || message.fate.kind !== "refused" || before !== "sending" || message.fate.local
        || message.messageId !== lastSubmitted || !message.composerAttempt || saving || takenOver || destroyed) return;
      const attempt = message.composerAttempt;
      if (text || attachments.length || compositionRevision !== attempt.draftAfterSend.compositionRevision) return;
      const reason = message.fate.machineOffline ? message.fate.detail || message.fate.reason : message.fate.reason;
      void restoreRefusedAttempt(attempt).then(restored => {
        if (!restored) return;
        intakeError = reason;
        void flushDrafts().then(() => ledger.apply({kind: "remove", messageId: message.messageId}))
          .catch(error => { intakeError = String(error); });
      });
    });
  });

  const runControlIntents: ComposerRunControlIntents = {
    chooseBackend: (row) => {
      applyRunSelectionIntent({ intent: "choose_backend", row });
    },
    chooseModel: (model, reasoningEffort) =>
      applyRunSelectionIntent({ intent: "choose_model", model, reasoningEffort }),
    chooseDeliveryMode: (mode) => { deliveryMode = mode; },
    send: () => void send(),
    stop: () => onStop?.()
  };

  /** The message got nowhere, so the person is put back where they were.
   *
   * Everything that was about to go comes back together — the content and the change it
   * was carrying — because that is the state they were in when they pressed Enter.
   */
  async function restoreRefusedAttempt(attempt: ComposerSendAttempt): Promise<boolean> {
    const restoration = restoreRefusedComposerSend(
      currentComposerDraft(),
      attempt,
      attachmentIntakesInFlight
    );
    if (!restoration.restored) return false;
    applyComposerDraft(restoration.draft, attempt.content);
    const restoredText = restoration.draft.text;
    const restoredRevision = restoration.draft.compositionRevision;
    await tick();
    const input = inputElement;
    if (
      input === null
      || text !== restoredText
      || compositionRevision !== restoredRevision
    ) return true;
    returnFocusToTheField();
    input.setSelectionRange(input.value.length, input.value.length);
    cursorAt = input.value.length;
    return true;
  }

  function intakeFiles(
    files: Iterable<File> | ArrayLike<File> | null | undefined, local = false
  ): Promise<void> {
    if (disabled || saving || declining) return Promise.resolve();
    intakeError = null;
    const destination = uploadDestination ?? (conversationId ? { kind: "conversation" as const, id: conversationId, expected_conversation_id: conversationId } : null);
    if (!destination) { intakeError = "File upload is unavailable until this conversation has a destination."; return Promise.resolve(); }
    for (const file of Array.from(files ?? [])) {
      try {
        for (const previous of pendingUploads.filter((entry) => entry.fileName === file.name && (entry.phase === "interrupted" || (entry.phase === "failed" && !entry.file)))) removeUpload(previous);
        const attachment = transfers.create(file, nextUploadId(), destination);
        if (local) attachment.phase = "local";
        publishAttachmentDraft(fileKey, [...pendingUploads, attachment]);
        recordDraftChange();
        if (!local) void transfers.start(attachment);
        void transfers.measure(attachment);
      } catch (error) { intakeError = error instanceof Error ? error.message : "The file could not be attached."; }
    }
    return Promise.resolve();
  }

  function removeUpload(upload: PendingAttachment): void {
    transfers.remove(upload);
    removeDraftUploads([upload]);
    recordDraftChange();
  }
  function queuedSend(messageId: string): SentMessage | null {
    const message = sentMessages?.find(messageId);
    return message && !message.fromServer
      && (message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local)) ? message : null;
  }

  /** Try Again: the ledger starts its files again and puts it back in the line. A file whose
   *  bytes are gone cannot go again by itself. This composer's own message comes back to the box
   *  to attach it; any other message says plainly what to do. */
  export async function retryPendingSend(messageId: string): Promise<boolean> {
    const message = queuedSend(messageId);
    if (!message || destroyed || !sentMessages) return false;
    if (await sentMessages.retry(messageId)) return true;
    if (message.composerAttempt) return restorePendingSend(message);
    void sentMessages.apply({ kind: "update", messageId, changes: {},
      fate: { kind: "refused", reason: SELECT_THE_FILE_AGAIN_NOTE, local: true } });
    return false;
  }

  export async function editPendingSend(messageId: string): Promise<boolean> {
    const message = sentMessages?.find(messageId);
    if (!message || destroyed || (message.fate.kind !== "refused" && !queuedSend(messageId))) return false;
    return restorePendingSend(message);
  }

  async function restorePendingSend(message: SentMessage): Promise<boolean> {
    const attempt = message.composerAttempt;
    if (!sentMessages) return false;
    const empty = text === "" && !attachments.length && voice.state.phase === "idle";
    if (!empty || inputDisabled || takenOver) {
      if (message.fate.kind === "refused" && !message.fate.local) return false;
      void sentMessages.apply({ kind: "update", messageId: message.messageId, changes: {},
        fate: { kind: "waiting", paused: "The newer draft is kept. Finish it before editing this message." } });
      return false;
    }
    const restored = attempt && restoreRefusedComposerSend(attempt.draftAfterSend, attempt, attachmentIntakesInFlight);
    if (restored && !restored.restored) return false;
    const pieces = attempt?.content ?? message.content.filter(part => !part.transfer) as SentMessagePiece[];
    const words = restored?.draft.text ?? pieces.flatMap(piece => piece.piece === "text" ? [piece.text] : []).join("\n\n");
    const files = editUploads(draftKey, destination, pieces, [...(restored?.draft.pendingUploads ?? messageUploads(message))]);
    const key = draftKey;
    saving = true;
    try {
      if (!await sentMessages.takeForEdit(message, key, words, files)) return false;
      if (destroyed || key !== draftKey) return true;
      for (const upload of files) if (upload.uploadId && upload.phase === "ready") upload.phase = "validating";
      if (restored) {
        const original = messageUploads(message)[0]?.destination ?? uploadDestination;
        restoredSendContext = {messageId: mintSentMessageId(), expectedConversationId: message.request?.conversation_id ?? message.conversationId,
          destination: original ? {...original} : undefined};
        deliveryMode = message.mode;
        runSelection = restored.draft.runSelection ?? null;
        compositionRevision = restored.draft.compositionRevision;
      } else {
        deliveryMode = "queue";
        recordDraftChange();
      }
      const missing = files.filter(upload => !upload.file && (upload.phase === "interrupted" || upload.phase === "failed"));
      restoreUploads(restored ? files : files.filter(file => !missing.includes(file)));
      if (missing.length) intakeError = restored ? "Select the missing attachments again before sending."
        : `Select ${missing.map(upload => upload.fileName).join(", ")} again before sending.`;
      void tick().then(() => returnFocusToTheField());
      return true;
    } catch (error) {
      if (key === draftKey) intakeError = String(error);
      return false;
    } finally { if (key === draftKey) saving = false; }
  }
  function uploadProgress(upload: PendingAttachment): string {
    if (upload.phase === "local") return "Ready";
    return upload.phase === "uploading" ? `Uploading ${Math.floor(upload.receivedBytes / Math.max(1, upload.byteCount) * 100)}%`
      : upload.phase === "validating" ? "Checking file…" : upload.phase === "ready" ? byteSizeText(upload.byteCount)
      : upload.error || "Select the file again.";
  }

  function onKeydown(event: KeyboardEvent): void {
    if (catalogMenuIsOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        menuWasDismissed = true;
        return;
      }
      // Only when there is something to move between or take. A menu that is open saying
      // there is nothing to offer is a sentence, not a list, and the keys stay the box's.
      if (matchingCatalogEntries.length > 0) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : matchingCatalogEntries.length - 1;
          activeCatalogEntryIndex =
            (activeCatalogEntryIndex + step) % matchingCatalogEntries.length;
          return;
        }
        const highlighted = matchingCatalogEntries[activeCatalogEntryIndex];
        if ((event.key === "Enter" || event.key === "Tab") && highlighted !== undefined) {
          event.preventDefault();
          void takeTheCatalogEntry(highlighted);
          return;
        }
      }
    }
  }

  /** Where the cursor is now, after the person typed or clicked.
   *
   * Read from the box rather than worked out, because every key that moves a cursor moves
   * it in its own way.
   */
  function readWhereTheCursorIs(): void {
    const input = inputElement;
    if (input === null) return;
    theCursorIsInTheBox = true;
    cursorAt = input.selectionStart ?? 0;
  }

  function textChanged(): void {
    recordDraftChange();
    readWhereTheCursorIs();
  }

  async function takeTheCatalogEntry(entry: ComposerCatalogEntry): Promise<void> {
    const underway = catalogTokenUnderway;
    if (underway === null) return;
    const written = entry.insertion_text;
    recordDraftChange();
    const rest = text.slice(underway.end);
    const preservedRest = written.endsWith(" ") && rest.startsWith(" ") ? rest.slice(1) : rest;
    setText(text.slice(0, underway.start) + written + preservedRest);
    menuWasDismissed = true;
    const cursorGoes = underway.start + written.length;
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(cursorGoes, cursorGoes);
    theCursorIsInTheBox = true;
    cursorAt = cursorGoes;
  }

  /** Start writing a command at the front of this message.
   *
   * A command is written by starting the message with a slash, so this puts one there and
   * hands the box straight back with the cursor just after it — which is where the name
   * goes, and is exactly where a person who typed the slash themselves would be. So the
   * menu opens by the one rule that opens it, and what command, and everything after it,
   * is still theirs to type.
   */
  async function startWritingACommand(): Promise<void> {
    recordDraftChange();
    if (!text.startsWith("/")) setText(`/${text}`);
    menuWasDismissed = false;
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(1, 1);
    theCursorIsInTheBox = true;
    cursorAt = 1;
  }

  /** A transcription landed. The words are in the draft the way typing them would have, and
   *  the composer settles with the cursor at the end. */
  async function landSpokenWords(joined: string): Promise<void> {
    recordDraftChange();
    setText(joined);
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(input.value.length, input.value.length);
    cursorAt = input.value.length;
  }

  /** Whether focus now arriving in the field is the composer handing it back. */
  let returningFocus = false;
  function returnFocusToTheField(): void {
    returningFocus = true;
    try { inputElement?.focus(); } finally { returningFocus = false; }
  }
  // Answering an ask or a question removes the buttons that held focus, and the page keeps
  // none. Give it to the box, but never take it from something the person chose.
  let wasTakenOver = false;
  $effect(() => {
    const answered = wasTakenOver && !takenOver;
    wasTakenOver = takenOver;
    if (!answered) return;
    void tick().then(() => {
      const active = document.activeElement;
      if (!destroyed && !inputDisabled && (active === null || active === document.body)) returnFocusToTheField();
    });
  });
  export function takeBackUnsentMessage(content: readonly SentMessagePiece[], uploads: readonly PendingAttachment[] = []): boolean {
    if (saving || declining || text !== "" || attachmentIntakesInFlight > 0 || attachments.length > 0 || voice.state.phase !== "idle") return false;
    if (content.some(piece => piece.piece === "attachment_upload")) return false;
    const files = editUploads(draftKey, destination, content, [...uploads]);
    restoreUploads(files);
    takeBackQueuedWords(content.flatMap(piece => piece.piece === "text" ? [piece.text] : []).join("\n\n"));
    return true;
  }

  let editing = false;

  export async function editHeld(message?: SentMessage): Promise<void> {
    if (!conversationId || !onDiscardHeldPrompt || editing || saving || takenOver || disabled) return;
    const origin = conversationId;
    const key = draftKey;
    const destination = uploadDestination ?? {kind: "conversation" as const, id: origin, expected_conversation_id: origin};
    const current = () => !destroyed && origin === conversationId && key === draftKey;
    async function finish(edit: HeldEdit): Promise<boolean> {
      const withdrawn = await withdrawEdit(edit, (id, operation) => onDiscardHeldPrompt?.(id, operation, edit.conversationId));
      if (!current()) return false;
      if (withdrawn === false) {
        for (const file of edit.files) transfers.remove(file);
        await saveDraft(key, { edit: undefined });
        return true;
      }
      if (withdrawn !== true || takenOver || saving) return false;
      if (edit.conversationId !== origin) {
        await finishEarlierEdit(key, edit);
        await sentMessages?.apply({kind: "remove", messageId: edit.messageId});
        return true;
      }
      // Release the saved edit only after the destination draft can survive another reload.
      const combined = withMissingUploads(pendingUploads, edit.files);
      await saveDraft(key, { words: queuedWords(edit.words), files: combined, edit: undefined });
      if (!current()) return false;
      runSelection ??= edit.runSelection ?? null;
      restoredSendContext = {messageId: mintSentMessageId(), expectedConversationId: origin, destination};
      publishAttachmentDraft(draftKey, combined);
      takeBackQueuedWords(edit.words);
      intakeError = null;
      await sentMessages?.apply({kind: "remove", messageId: edit.messageId});
      return true;
    }

    editing = true;
    try {
      const previous = await savedEdit(key);
      if (!current() || (!message && previous?.conversationId !== origin)) return;
      if (previous && !await finish(previous)) return;
      if (!current() || !message || message.conversationId !== origin || previous?.messageId === message.messageId) return;
      let id = nextUploadId();
      const edit = await secureEdit(key, message, destination, transfers, () => id++);
      if (current()) await finish(edit);
    } catch (error) {
      if (current()) intakeError = error instanceof Error ? error.message : "Edit could not restore the message.";
    } finally { editing = false; }
  }

  $effect(() => {
    if (conversationId && !takenOver && !disabled && !saving) {
      draftKey;
      untrack(() => void editHeld());
    }
  });

  function queuedWords(words: string): string {
    return words ? [text.trimEnd(), words].filter(Boolean).join("\n\n") : text;
  }

  function takeBackQueuedWords(words: string): void {
    deliveryMode = "queue";
    setText(queuedWords(words));
    recordDraftChange();
    void tick().then(() => {
      const input = inputElement;
      if (destroyed || input === null) return;
      returnFocusToTheField();
      input.setSelectionRange(input.value.length, input.value.length);
      cursorAt = input.value.length;
    });
  }
  function fieldFocused(): void {
    readWhereTheCursorIs();
    if (!returningFocus) onFieldChosen?.();
  }
  function fieldPressed(): void {
    readWhereTheCursorIs();
    onFieldChosen?.();
  }

  onMount(() => {
    // A write the app update replaced came back: ask home about every send still unknown.
    const recoveredWrite = (): void => { void sentMessages?.check(); };
    window.addEventListener("panels:update-write-recovered", recoveredWrite);
    return () => {
      destroyed = true;
      window.removeEventListener("panels:update-write-recovered", recoveredWrite);
    };
  });
</script>

<section
  class="c2-composer"
  data-conversation-composer
>
  <div class="chat-box-stack">
    {@render queue?.()}
    {#snippet tiles()}<ReplyTiles {answers} />{/snippet}
    <Composer beforeAttachments={answers.text ? tiles : undefined}
      bind:text={() => text, setText}
      bind:input={inputElement}
      placeholder={shownPlaceholder}
      inputAttributes={{ "data-conversation-input": "" }}
      boxAttributes={{ "data-conversation-box": "", "aria-label": "Conversation composer",
        // These words come back by themselves. A saved start reloads without a press, so a second copy must not cover them.
        ...(startedFromSaved ? { "data-composer-draft": "" } : {}) }}
      disabled={inputDisabled}
      {attachments}
      attachmentProgress={uploadProgress}
      attachmentsDisabled={questionForbidsAttachments}
      addHidden={questionForbidsAttachments}
      deferCapture onFiles={(chosen, local) => void intakeFiles(chosen, local)}
      onFilesRefused={(reason) => {
        if (questionForbidsAttachments) filesRefusedBy = shownQuestion;
        else intakeError = reason;
      }}
      onRemoveAttachment={removeUpload}
      onRetryAttachment={(upload) => void transfers.start(upload)}
      {voice}
      onCommand={() => void startWritingACommand()}
      onsubmit={() => void send()}
      onkeydown={onKeydown}
      onFieldInput={textChanged}
      onFieldKeyup={readWhereTheCursorIs}
      onFieldClick={fieldPressed}
      onFieldFocus={fieldFocused}
      onFieldBlur={() => { theCursorIsInTheBox = false; }}
      {onFieldChosen}
      asking={panelTakesTheBox}
      askKey={userInput?.requestId ?? ask?.askId ?? null}
      animateAsk={animateAskEntrance}
    >
      {#snippet askPanel()}
        {#if userInput}
          <UserInputQuestionPanel
            bind:this={questionPanel}
            messageKey={draftKey}
            bind:acceptsOwnAnswer={questionTakesOwnAnswer}
            bind:activeQuestionId
            bind:commitReady={questionCommitReady}
            framed={false}
            ownAnswer={text}
            ownAttachments={questionAttachments}
            onQuestionDraftChange={restoreQuestionDraft}
            onOwnAnswerUsed={clearQuestionDraft}
            onWriteOwnAnswer={() => inputElement?.focus()}
            request={userInput}
            onStop={undefined}
            canDecline={userInput.canDecline === true}
            onDecline={onDeclineUserInput ? declineQuestion : undefined}
            declineReady={voice.state.phase === "idle"}
            borrowedFiles={() => openAttachmentDraft(draftKey)}
            busy={inputDisabled || questionUploadBusy}
            uploadDestination={uploadDestination ?? { kind: "conversation", id: conversationId ?? "", expected_conversation_id: conversationId }}
            answerAvailable={userInputAvailable}
            note={userInputNote}
            filesTried={filesRefusedBy !== null && filesRefusedBy === shownQuestion}
            onSubmit={(answers) => onSubmitUserInput?.(answers)}
          />
        {:else if takenOver && ask}
          <PermissionAskCard
            docked
            ask={ask}
            framed={false}
            answerAvailable={permissionAvailable}
            busy={disabled}
            note={askNote}
            onStop={undefined}
            onAnswer={(optionId) => onAnswer?.(optionId)}
          />
        {/if}
      {/snippet}
      {#snippet catalog()}
        {#if catalogMenuIsOpen}
          <ComposerCatalogMenu
            entries={matchingCatalogEntries}
            activeIndex={activeCatalogEntryIndex}
            anyEntriesAtAll={eligibleCatalogEntries.length > 0}
            onChoose={(entry) => void takeTheCatalogEntry(entry)}
            onHighlight={(index) => (activeCatalogEntryIndex = index)}
            pointerReallyMoved={() => pointerReallyMoved}
          />
        {/if}
      {/snippet}
      {#snippet submit(microphone: Snippet)}
        {#if showRunPicker}
          <ComposerRunControls
            view={runControlsView}
            onRetry={onRetryModelChoices}
            {onSaveAccount}
            intents={runControlIntents}
            bind:snapshots={backends}
            beforeSubmit={microphone}
            asking={panelTakesTheBox}
            askCommitReady={userInput !== null && questionCommitReady && text.trim() === "" && attachments.length === 0}
          />
        {:else}
          <span class="chat-submit">{@render microphone()}</span>
        {/if}
      {/snippet}
    </Composer>
  </div>

  {#if intakeError || errorNote}
    <div class="chat-receipt" role="alert" data-conversation-error>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5h.01M10.3 4.2 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" /></svg>
      <span>{intakeError ?? errorNote}</span>
    </div>
  {:else if undeliveredReason}
    <SystemLine mark="failure" role="alert" data-conversation-undelivered-note="">{messageNotDelivered(undeliveredReason)}</SystemLine>
  {:else if fateNote}
    <div class="c2-fate" data-conversation-fate>{fateNote}</div>
  {/if}
</section>

<style>
  .c2-composer { display: grid; gap: var(--cv-s2); }

  .c2-fate {
    padding-inline: var(--cv-s2);
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
  }
</style>
