<script lang="ts">
  import { inPlainWords } from "../../lib/api";
  import type { CloudView } from "../../../../server/shared/cloud";
  import { cloudLineReader, healthIsBehind } from "../../lib/cloud/words";
  import { unreadMessage } from "../../../../server/shared/conversation";
  import type { PendingAttachment, UploadDestination, ComposerSendContext } from "../../lib/conversation/attachmentUploads/contracts";
  import type { ConversationViewStatus } from "../../lib/conversation/view/contracts";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { canSwitchAccount } from "../../lib/conversation/modelPicker";
  import { accountCards, chosenAccountId } from "../../lib/conversation/accountCards";
  import { accountName, accountWasRemoved, removedAccount } from "../../lib/agentAccounts";
  import type { EmployeeConfigurationSnapshot } from "../../lib/types";
  import { machineName, machineActivityKnown, EXTERNAL_LOCALE, type TicketLocale } from "../../lib/ticketMachines";
  import { readKnownMachines } from "../../lib/machines/knownMachines.svelte";
  import { executorAnswerAvailable, executorAnswerSentence, executorAskUncertain } from "../../lib/conversation/executorEvidence";
  import { answeredOnItsPage, readOnItsPage, repliedOnItsPage } from "../../lib/review/returnPlace";
  import type { HistoryOwnerKind } from "../../lib/catalogs/history";
  /** A conversation, bound to the system that runs it.
   *
   * The pane above this draws; this is what makes it live. It opens a conversation by id,
   * replays the rows after the one it holds and then keeps going, keeps the messages this
   * browser has sent that the record has not caught up with yet, and turns the pane's four
   * gestures — send, stop, answer, New — into the calls that do them.
   *
   * Opening, reloading, and opening on a second device are the same act: say which row you
   * hold and take everything after it. That is why nothing here is special-cased for a
   * reload, and why coming back to the tab is the same call as arriving.
   *
   * A caller with no conversation yet passes null. Nothing here starts one: the message is
   * what brings a conversation into being, and ``sendMessage`` says which one it went into.
   * So a Ticket nobody has run and a Ticket mid-turn are the same box, and there is no state
   * a person has to get themselves out of before they can type.
   */
  import {SvelteSet} from "svelte/reactivity";
  import {openedRowsOf} from "../../lib/conversation/openedRows";
  import { onMount, setContext, tick, untrack, type Snippet } from "svelte";
  import ConversationPane from "./ConversationPane.svelte";
  import { statusForAsks } from "../../lib/conversation/askEntrance";
  import {ConversationViewReader,readMessageReceipts,type ViewReaderAnchor} from "../../lib/conversation/view/reader.svelte";
  import {copyViewReaderAnchor} from "../../lib/conversation/view/copyAnchor";
  import {pageCover,returningConversationAnchor,sayConversationPlace} from "../../lib/pageSwipe/pagePlace.svelte";
  import {rowForBody} from "../../lib/conversation/view/presentation";
  import { retryAnswers } from "../../lib/sendAnswers";
  import { LIMIT_RETRY, continuation, retryPrefix, type LimitRetry } from "../../lib/conversation/limitRetry";
  import { modelDisplayName, fateSentence, sendBodyFor, type ConversationSendOutcome, type RunSelection, type RunValues } from "../../lib/conversation/composer";
  import { dropUploads, editableUploadsFromRecorded, RESEND_RECORDED_MESSAGE, uploadsFromRecorded, type ResendRecordedMessage } from "../../lib/conversation/resendRefused";
  import { chatAnswersOwner, type ChatAnswersOwner } from "../../lib/chatPages/chatPage";
  import { readOwnerSend, type SendOwner } from "../../lib/conversation/ownerSend";
  import { MACHINE_WAITING_REASON, type MachineWaitingReason } from "../../lib/conversation/heldPrompts";
  import {
    heldPromptLenses,
    conversationLensPreference,
    rememberConversationLensPreference,
    type ConversationLens
  } from "../../lib/conversation/lens";
  import type { ConversationState } from "../../lib/conversation/conversationState";
  import {
    eligibleOwnerReadSequence,
    watchOwnerReadAttention
  } from "../../lib/conversation/ownerRead";
  import { queryClient } from "../../lib/queryClient";
  import { reconcileResources } from "../../lib/changeStream";
  import { withinScreenWait } from "../../lib/mutate";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import { get } from "svelte/store";
  import { connectionStatus, onConnected } from "../../lib/liveSocket";
  import { isRegularStaffUnreachable, NOT_DONE_UNREACHABLE, NOT_SENT_UNREACHABLE, pressOnce, reachRegularStaff, shownReadError } from "../../lib/connectionSign";
  import { connectionNow, isRepeatedRead } from "../../lib/repeatedReads";
  import SystemLine from "./SystemLine.svelte";
  import { mintSentMessageId } from "../../lib/conversation/outgoing";
  import { hasNoConversation, isInEarlierHistory, isKnownFromItsRowOnly, isMessageOutcomeRowKind, isWaitingOnTheRecord, type SentMessage } from "../../lib/conversation/sentMessages/fate";
  import { messageUploads, requestContent } from "../../lib/conversation/sentMessages/parts";
  import { ASK_FIRST_WAIT_MILLISECONDS, sentMessageLedger, sentMessageLedgerKey, type SentMessageLedger } from "../../lib/conversation/sentMessages/ledger.svelte";
  import {
    liveAskFrom,
    liveUserInputFrom
  } from "../../lib/conversation/transcript";
  import {
    answerPermissionAsk,
    answerUserInput,
    declineUserInput,
    advanceOwnerRead,
    discardHeldPrompt,
    interruptConversation,
    promoteHeldPrompt,
    readConversation,
    readComposerCatalog,
    ConversationWireError,
    type BackendSnapshot,
    type ConversationBackendKey,
    type ConversationStartValues,
    type ComposerCatalogEntry,
    type ConversationView,
    type DeliveredMessage,
    type OwnerSendBody,
    type PastConversation,
    type PromptDeliveryMode,
    type SentMessagePiece,
    type UserInputAnswers
  } from "../../lib/conversation/wire";

  let {
    locale,
    machineId,
    savedMachineName,
    conversationId = null,
    ownerLoading = false,
    persistenceKey,
    uploadOwner = null,
    label,
    backends = $bindable([]),
    senderLabel = "owner",
    startValues = null,
    runningBackendKey = $bindable(),
    conversationState = $bindable(null),
    waitingOnPage = null,
    answerShowsOnPage = false,
    composerPlaceholder,
    emptyState,
    sendMessage,
    onNewConversation,
    onSaveAccount,
    readOnly = false,
    readOnlyNotice,
    historyOwner,
    pastConversations = [],
    selectedPastConversationId = $bindable(null),
    workerSetup = null,
    runningCommand = false,
    cloud = null,
    title = null,
    subtitle = null
  }: {
    /** Who this conversation is with, for the pane's top bar. */
    title?: string | null;
    /** Who is doing the work, said quietly after the title ("Debugging worker"). */
    subtitle?: string | null;
    /** The conversation to show, or null for a caller that has not started one. */
    locale?: TicketLocale;
    machineId?: string;
    savedMachineName?: string | null;
    conversationId?: string | null;
    /** The owner is still reading which conversation belongs here. */
    ownerLoading?: boolean;
    /** Stable owner identity used before the server assigns a Conversation id. */
    persistenceKey: string;
    uploadOwner?: Pick<UploadDestination, "kind" | "id"> | null;
    label: string;
    backends?: readonly BackendSnapshot[];
    /** Who the messages sent from here are from. Recorded on the row, display-only. */
    senderLabel?: string;
    /** What a conversation started here right now would run on, as the owner that would
     *  start it answers. It is what the rail and the pickers show while there is no
     *  conversation, and it is only ever shown: a message still carries nothing but what
     *  somebody picked. Null is nobody having answered yet — the caller has not asked, or
     *  the read has not come back — and then there is nothing to show rather than a guess. */
    startValues?: ConversationStartValues | null;
    /** The backend in force, read back out for a caller that says so in its own words:
     *  what this conversation is running on, or what one started here would be. Null
     *  until one of those two can answer. */
    runningBackendKey?: ConversationBackendKey | null;
    /** How far open the conversation is, for a page that wants it as a layer over itself;
     *  null for one that does not, which is the conversation filling its container as it
     *  always has. The page says what it opens in by initialising what it binds; the
     *  conversation writes back when the person moves it. Nothing here reads it — it goes
     *  straight through to the pane, which is where the state is drawn. */
    conversationState?: ConversationState | null;
    /** A proposal on the page awaits the person's approval (see ConversationPane). */
    waitingOnPage?: "approval" | "answer" | null;
    /** A sent message leaves the page in view (see ConversationPane). */
    answerShowsOnPage?: boolean;
    composerPlaceholder?: string;
    emptyState?: Snippet;
    /** Hand a message to whoever owns this conversation, and say what became of it. A
     *  sender with no conversation is making one, and the answer names it. */
    sendMessage: (body: OwnerSendBody) => Promise<DeliveredMessage>;
    onNewConversation?: () => Promise<void | boolean>;
    /** Programs without in-chat switching can save an account for the next conversation. */
    onSaveAccount?: (choice: EmployeeConfigurationSnapshot) => Promise<unknown>;
    /** One display boundary for historical transcripts. The pane removes every action. */
    readOnly?: boolean;
    /** Why this conversation takes no message, when it is not a past one. */
    readOnlyNotice?: Snippet;
    /** The owner's earlier conversations, handed straight to the pane. The caller says
     *  which ones are past, because only it knows which conversation is the current one. */
    historyOwner?: {kind:HistoryOwnerKind;id:string};
    pastConversations?: readonly PastConversation[];
    /** Which earlier conversation the owner picked, or null for the current one. The
     *  caller opens what this names by passing it back as ``conversationId``. */
    selectedPastConversationId?: string | null;
    /** The owning Ticket's Worker being prepared, handed straight to the pane's status line. */
    workerSetup?: import("../../lib/navigation/contracts").WorkerSetup | null;
    /** The owning Ticket's stage runs its command; the status line says so while no turn runs. */
    runningCommand?: boolean;
    /** The cloud computer of the owner, or null. */
    cloud?: CloudView | null;
  } = $props();

  let view = $state<ConversationView | null>(null);
  // Ticket suggestions use the same resolved workspace as ordinary creation.
  let pickerTicketId = $derived(uploadOwner?.kind === "ticket" ? uploadOwner.id : null);
  const destinationMachineId = $derived(view?.machine_id ?? machineId ?? startValues?.machine_id);
  const machines = readKnownMachines(() => !!destinationMachineId, () => queryClient);
  const destinationName = $derived(machineName(locale, destinationMachineId, machines.list, savedMachineName));
  let remote = $derived(locale === EXTERNAL_LOCALE);
  const healthQuery = createQuery(() => ({...queries.executorHealth(destinationMachineId ?? ""), enabled:remote && !!destinationMachineId}), () => queryClient);
  const machineSilent = $derived(remote && (healthQuery.isError || !machineActivityKnown(healthQuery.data)));
  const healthBehind = $derived(remote && !healthQuery.isError && healthIsBehind(cloud, healthQuery.data));
  const readCloudLine = cloudLineReader();
  const cloudLine = $derived(readCloudLine(destinationMachineId, cloud, healthBehind));
  // A cloud computer that does not run is no fault: its own line says why nobody hears from it.
  let activityUncertain = $derived(machineSilent && !healthBehind && cloudLine === null);
  const pickerQuery = createQuery(() => ({
    ...queries.ticketBackends(pickerTicketId ?? "", machineId, locale, startValues),
    // A Mac Regular Staff cannot reach cannot list its models: the read would only be refused (409)
    // again on every change. It reads when the Mac is back.
    enabled: pickerTicketId !== null && !readOnly && startValues?.workspace_folder !== undefined && !machineSilent
  }), () => queryClient);
  let pickerReadError = $derived.by(() => {
    const problem = pickerTicketId === null ? null : shownReadError(pickerQuery.error, pickerQuery.data !== undefined);
    return problem && !isRepeatedRead(problem, $connectionNow) ? sentenceFor(problem) : null;
  });
  async function retryScopedChoices(): Promise<void> {
    if (pickerTicketId === null) return;
    await queryClient.fetchQuery({...queries.ticketBackends(pickerTicketId,
      machineId, locale, startValues, true), staleTime: 0});
  }

  // The record says why messages wait for the machine, so it is read again when the
  // machine's presence moves. The first presence seen is the one the open already read.
  let presenceSeen: string | null = null;
  $effect(() => {
    const presence = remote && healthQuery.data ? `${healthQuery.data.mode}:${healthQuery.data.presence}` : null;
    const previous = presenceSeen;
    presenceSeen = presence;
    if (presence !== null && previous !== null && presence !== previous && openedId) untrack(() => void refreshView());
  });
  let reader = $state<ConversationViewReader | null>(null);
  let viewAnchor=$state<ViewReaderAnchor|null>(null);
  onMount(()=>sayConversationPlace(()=>openedId?{id:openedId,anchor:viewAnchor&&copyViewReaderAnchor(viewAnchor)}:null));
  let viewFolds=new Set<string>();
  let openTools=new SvelteSet<string>();
  /** How many frames have said the conversation is alive. Only its movement is read, and
   *  it is held apart from the feed so that saying "still working" costs the thread
   *  nothing: a frame with no words in it moves this and touches no row. */
  let connectionTrouble = $state(false);
  let fateNote = $state<string | null>(null);
  let fateNoteIsTerminal = $state(false);
  let fateNoteMessageId = $state<string | null>(null);
  let visibleFateNote = $derived(fateNote);
  let queueError = $state<string | null>(null);
  let errorNote = $state<string | null>(null);
  let askNote = $state<string | null>(null);
  let askNoteSaved = $state<"answer" | "decline" | null>(null);
  const currentAskNote = $derived(askNoteSaved ? executorAnswerSentence("saved", destinationName, askNoteSaved === "decline") : askNote);
  let askNoteKey = $state<string | null>(null);
  /** The asks that the server took an answer for. A card stays until the tail says that
   *  its ask is over, and a second press in that moment must not send a second answer. */
  let answeredPermissionAsk: string | null = null;
  let answeredUserInput: string | null = null;
  let busy = $state(false);
  let opening = $state(false);
  let lens = $state<ConversationLens>("focus");
  /** The conversation this component currently has open. It follows the prop, and a start
   *  sets it directly, because the message that caused the start has to go somewhere now
   *  rather than after the parent's own state has come back round. */
  let openedId = $state<string | null>(null);

  function selectConversation(id: string | null): void {
    openedId = id;
    queueError = null;
    lens = conversationLensPreference(id);
  }

  function selectLens(choice: ConversationLens): void {
    lens = choice;
    rememberConversationLensPreference(openedId, choice);
  }
  /** A first message's conversation, between its answer and the page opening it. */
  let awaitingConversation = $state<string | null>(null);
  let documentIsVisible = $state(false);
  let windowIsFocused = $state(false);
  /** Every browser attention event moves this value. Focus can return without changing
   *  the cached booleans, and that event must still retry rows that arrived while away. */
  let attentionPulse = $state(0);

  /** Whether there is a conversation here at all. Holding an id is not the same as one
   *  existing: a Ticket names its conversation before a person opens the page, and this
   *  page puts an id in the address before anything has been started under it. Only the
   *  record answering is a conversation. */
  let started = $derived(view !== null);
  /** Known to hold nothing yet: no conversation has been started here, or the record
   *  answered and has no events at all. Loading is neither, so nothing shows meanwhile. */
  let nothingSaidYet = $derived(
    (!started && (conversationId ?? null) === null && !ownerLoading)
    || (reader !== null && reader.status !== null && !reader.loading && reader.coverage === 0
      && reader.pages.every(page => page.items.length === 0))
  );
  let rows = $derived((reader?.pages ?? []).flatMap(page=>page.items.flatMap(item=>
    item.kind==='row'&&item.body.kind==='inline' ? [rowForBody(item,item.body.value)] : [])));
  let visibleRows = $derived(rows);
  /** The replaced reader, while its successor for the same conversation has no status yet. */
  let replacedReader=$state.raw<{id:string;status:ConversationViewStatus|null}|null>(null);
  let askStatus=$derived(statusForAsks(reader,replacedReader));
  let ask = $derived.by(()=>{
    if(askStatus?.pending_permission===null)return null;
    const row=liveAskFrom(visibleRows);if(row!==null)return row;
    const pending=view?.pending_permission_ask;
    return pending&&pending.ask_id===askStatus?.pending_permission?.request_id ? {askId:pending.ask_id,title:pending.title,detail:pending.detail,reason:pending.reason,options:pending.options}:null;
  });
  let userInput = $derived.by(()=>{
    if(askStatus?.pending_user_input===null)return null;
    const row=liveUserInputFrom(visibleRows);if(row!==null)return row;
    const pending=view?.pending_user_input;
    return pending&&pending.request_id===askStatus?.pending_user_input?.request_id ? {requestId:pending.request_id,canDecline:pending.can_decline===true,questions:pending.questions}:null;
  });
  // An ask that is over can come again under the same id, so its answer is forgotten.
  $effect(() => { if (ask === null) answeredPermissionAsk = null; });
  $effect(() => { if (userInput === null) answeredUserInput = null; });
  let permissionAvailable = $derived(executorAnswerAvailable(view,"permission",ask?.askId,locale,
    askStatus?.pending_permission?.request_id === ask?.askId));
  let userInputAvailable = $derived(executorAnswerAvailable(view,"user_input",userInput?.requestId,locale,
    askStatus?.pending_user_input?.request_id === userInput?.requestId));
  let executorAnswers = $derived(rows.filter(row => (row.kind === "permission_ask" || row.kind === "user_input") && row.answerFate).flatMap(row => { const sentence = executorAnswerSentence((row as {answerFate:"saved"|"applied"|"unconfirmed"}).answerFate, destinationName, row.kind === "user_input" && row.state === "declined"); return sentence === null ? [] : [{answerId:row.key,sentence}]; }));
  const permissionCustomNote = $derived(askNoteKey === `permission:${ask?.askId}` ? currentAskNote : null);
  const userInputCustomNote = $derived(askNoteKey === `user_input:${userInput?.requestId}` ? currentAskNote : null);
  const permissionAvailabilityUnknown = $derived(permissionCustomNote === null && remote && !permissionAvailable);
  const userInputAvailabilityUnknown = $derived(userInputCustomNote === null && remote && !userInputAvailable);
  let permissionNote = $derived(permissionCustomNote ?? (permissionAvailabilityUnknown ? executorAskUncertain(destinationName) : null));
  let userInputNote = $derived(userInputCustomNote ?? (userInputAvailabilityUnknown ? executorAskUncertain(destinationName) : null));
  // What the composer has picked, so a refused message sent again from the thread runs
  // under the model the person is looking at — the one its next step asks them to choose.
  let composerSelection = $state.raw<RunSelection | null>(null);
  let pane: ReturnType<typeof ConversationPane> | undefined;
  const sendOwner = $derived<SendOwner | null>(
    uploadOwner && uploadOwner.kind !== "conversation" ? { kind: uploadOwner.kind, id: uploadOwner.id } : null
  );
  /** Every message sent to this destination, from this page, from Review, or before a reload.
   *  The ledger owns each one's fate; this page feeds it what the record says and draws it. */
  const ledger = $derived<SentMessageLedger>(sendOwner
    ? sentMessageLedger(sentMessageLedgerKey(sendOwner), sendOwner) : sentMessageLedger(persistenceKey));
  // Resend on a message the conversation turned away: the same words and kept files, read
  // back from the conversation, as a new message with the choice it was first sent with.
  setContext<ChatAnswersOwner>(chatAnswersOwner, () => readOnly ? null : sendOwner);
  setContext<MachineWaitingReason>(MACHINE_WAITING_REASON, () => view?.machine_waiting_reason ?? null);
  setContext<ResendRecordedMessage>(RESEND_RECORDED_MESSAGE, {
    available: () => !readOnly,
    edit: async (recordedIn, content) => {
      if (readOnly || recordedIn !== openedId) return false;
      const {uploads, failure} = await editableUploadsFromRecorded(recordedIn, content, destinationNow(recordedIn));
      const edited = !readOnly && recordedIn === openedId
        && editUnsentMessage(content.filter(piece => piece.piece === "text"), uploads, failure);
      if (!edited) dropUploads(uploads);
      return edited;
    },
    editLocal: async messageId => {
      const candidate = ledger.find(messageId);
      if (readOnly || !candidate || candidate.fate.kind !== "refused") return false;
      const edited = await pane?.editPendingSend(messageId);
      if (!edited) errorNote = "Finish the current draft before editing this message.";
      return edited ?? false;
    },
    resend: async (recordedIn, content, mode, messageId, refusedSequence) => {
      if (readOnly || recordedIn !== openedId) return false;
      const uncertain = refusedSequence === undefined;
      if (uncertain && (!sendOwner || !messageId)) return false;
      let answers: ComposerSendContext["answers"];
      if (sendOwner && messageId) {
        try {
          const answer = await readOwnerSend(sendOwner, messageId);
          if ((uncertain && answer?.outcome !== "uncertain") || recordedIn !== openedId) return false;
          answers = retryAnswers(answer);
        } catch { return false; }
      }
      const destination = destinationNow(recordedIn);
      let uploads: PendingAttachment[];
      try {
        uploads = await uploadsFromRecorded(recordedIn, content, destination);
      } catch (error) {
        errorNote = "An attachment could not be sent again, so nothing was sent. " + sentenceFor(error);
        return false;
      }
      const sent = !readOnly && recordedIn === openedId && (await send(content.filter(piece => piece.piece === "text"),
        mode, composerSelection, undefined,
        { messageId: mintSentMessageId(), expectedConversationId: destination.expected_conversation_id, uploads, answers }, refusedSequence)) !== "refused";
      if (!sent) dropUploads(uploads);
      return sent;
    }
  });
  /** Where a message from this page goes: its owner, or this conversation when it has none. */
  function destinationNow(conversation: string): UploadDestination {
    return { ...(uploadOwner ?? { kind: "conversation" as const, id: conversation }), expected_conversation_id: conversation };
  }
  function editUnsentMessage(content: readonly SentMessagePiece[], uploads: readonly PendingAttachment[], failure: unknown): boolean {
    const edited = pane?.takeBackUnsentMessage(content, uploads) ?? false;
    if (!edited) errorNote = "Finish the current draft before editing this message.";
    else errorNote = failure === null ? null : "An attachment could not be brought back. " + sentenceFor(failure);
    return edited;
  }

  const navigation = navigationApplication();
  // Another device can advance the same read position. A late record or sidebar
  // answer must never undo a confirmed read.
  const sidebarReadThrough = $derived.by(() => {
    const fact = openedId && navigation?.selectors.effective?.conversations.get(openedId)?.message_for_owner;
    return fact && fact.state === "fresh" ? fact.provenance.boundary : 0;
  });
  const readThrough = $derived(Math.max(view?.owner_read_through_sequence ?? 0, sidebarReadThrough));
  let advancingRead: { conversationId: string; sequence: number } | null = null;
  $effect(() => {
    void attentionPulse;
    if (view !== null && !(reader && ['loading', 'placing', 'error'].includes(reader.entryPhase))) {
      const eligibleSequence = eligibleOwnerReadSequence({
        conversationState,
        // The copy of a page that a swipe returns to can hide a message that came since.
        documentIsVisible: documentIsVisible && !pageCover.up,
        // Focus can leave the top document through a preview iframe without a window
        // blur event. Ask the document again when a new row is about to be credited.
        windowIsFocused: windowIsFocused && document.hasFocus(),
        deliveredLatestSequence: reader?.transcript ? reader.safeReadThroughSequence : 0,
        ownerReadThroughSequence: readThrough
      });
      if (
        eligibleSequence === null
        || (advancingRead?.conversationId === view.conversation_id
          && eligibleSequence <= advancingRead.sequence)
      ) return;
      const reading = view;
      const previousRead = readThrough;
      const latestMessage = reader?.status?.rest.latest_owner_message_sequence ?? 0;
      const request = {
        conversationId: reading.conversation_id,
        sequence: eligibleSequence
      };
      advancingRead = request;
      readOnItsPage(reading.conversation_id);
      void advanceOwnerRead(reading.conversation_id, eligibleSequence)
        .then((advanced) => {
          // A confirmed read invalidates its exact conversation before any recovery can
          // reuse older knowledge, even after a pane switch or the Query optimization.
          navigation?.owner.invalidateDurableFact(reading.conversation_id, "message_for_owner", advanced);
          // Tool progress advances the transcript too. Only a newly read message
          // changes the lists and counts that need an immediate check.
          if (unreadMessage(latestMessage, previousRead) && latestMessage <= advanced) void reconcileResources();
          if (view?.conversation_id === reading.conversation_id) {
            view = {
              ...view,
              owner_read_through_sequence: Math.max(view.owner_read_through_sequence, advanced)
            };
          }
        })
        .catch(() => {
          if (advancingRead === request) {
            advancingRead = null;
          }
        });
    }
  });

  onMount(() => watchOwnerReadAttention(document, window, (attention) => {
    // The saved anchor goes through hiding unchanged. A reader scrolled up comes back
    // to that line, and a reader at the newest line comes back to the newest line,
    // including anything that arrived while the tab was hidden.
    documentIsVisible = attention.documentIsVisible;
    windowIsFocused = attention.windowIsFocused;
    attentionPulse += 1;
  }));
  let running = $derived(reader?.status ? reader.status.activity === "working" || reader.status.activity === "waiting_for_you" : view?.is_running ?? false);
  // The conversation's own backend, and before there is one what starting it would use.
  // Those are the only two answers there are: a backend nobody has said is not shown.
  let backendKey = $derived<ConversationBackendKey | null>(
    view?.backend_key ?? startValues?.backend_key ?? null
  );
  $effect(() => {
    runningBackendKey = backendKey;
  });
  let pickerBackends = $derived(pickerTicketId === null ? backends : pickerQuery.data ?? []);
  const accounts = createQuery(() => queries.agentAccounts(), () => queryClient);
  const drivers = createQuery(() => queries.drivers(), () => queryClient);
  let switchable = $derived(view !== null && view.account_id != null && canSwitchAccount(view.backend_key, drivers.data?.drivers));
  let accountId = $derived(view === null ? startValues?.account_id ?? null : view.account_id ?? null);
  let backendSnapshot = $derived.by(() => {
    if (backendKey === null) return null;
    const chosen = chosenAccountId(pickerBackends, backendKey, accountId);
    return accountCards(pickerBackends).find(card => card.account_id === chosen)
      ?? pickerBackends.find(card => card.backend_key === backendKey) ?? null;
  });
  async function saveAccount(next: string | null): Promise<void> {
    if (view === null || onSaveAccount === undefined) return;
    const saved = startValues?.backend_key === view.backend_key ? startValues : view;
    await onSaveAccount({ employee_backend: view.backend_key, employee_launch_model: saved.model,
      employee_launch_reasoning_effort: saved.reasoning_effort, employee_account_id: next });
  }
  async function chooseNextAccount(next: string): Promise<void> {
    errorNote = null;
    try { await saveAccount(next); } catch (error) { errorNote = sentenceFor(error); }
  }
  let accountLine = $derived.by(() => {
    if (readOnly || ownerLoading) return null;
    if (view && composerSelection && composerSelection.backendKey !== view.backend_key) {
      return { text: running ? "The next message will switch agents after this turn ends." : "The next message will switch agents in this chat." };
    }
    const pickedId = switchable ? composerSelection?.accountId ?? accountId : accountId;
    const removed = removedAccount(accounts.data, pickedId);
    const removedText = removed && `${accountWasRemoved(removed.name)} Choose another one in the model menu.`;
    if (view === null) {
      const picked = composerSelection !== null
        && (composerSelection.accountId !== undefined || composerSelection.backendKey !== startValues?.backend_key);
      return removedText && !picked ? { text: removedText } : null;
    }
    if (switchable) {
      if (removedText) return { text: removedText };
      const card = accountCards(pickerBackends).find(card => card.account_id === pickedId);
      if (card?.readiness.login.state === "signed_out") return { text: "Not signed in on this machine. Choose another account in the model menu." };
      if (pickedId === accountId) return null;
      const label = card?.account_name ?? "the selected account";
      return { text: running ? `The next message will use ${label} after this turn ends.` : `The next message will use ${label}.` };
    }
    if (onSaveAccount === undefined || accountId === null) return null;
    const next = startValues?.backend_key === view.backend_key ? startValues.account_id ?? null : null;
    const nextName = next === null || next === accountId || removedAccount(accounts.data, next) ? null : accountName(accounts.data, next);
    if (nextName === null) return removedText ? { text: removedText } : null;
    const isDefault = accounts.data?.accounts.find(account => account.account_id === accountId)?.is_default === true;
    return {
      text: `${removed ? "" : `This conversation stays on ${accountName(accounts.data, accountId)}. `}The next one uses ${nextName}.`,
      undo: () => saveAccount(removed || isDefault ? null : accountId)
    };
  });
  let current = $derived<RunValues>({backendKey:view?.backend_key??null,accountId:view?.account_id??null,model:view?.model??null,reasoningEffort:view?.reasoning_effort??null});
  // What a pick is measured against: the conversation's own values, or before there is one
  // what starting it would use.
  let runsNow = $derived<RunValues>(view !== null ? current : {
    backendKey: startValues?.backend_key ?? null,
    accountId: startValues?.account_id ?? null,
    model: startValues?.model ?? null,
    reasoningEffort: startValues?.reasoning_effort ?? null
  });
  setContext<LimitRetry>(LIMIT_RETRY, {
    get latest() {
      const turn = reader?.status?.rest.latest_turn;
      return !readOnly && !running && turn?.ending === "failed" ? turn.key : null;
    },
    get accounts() {
      return switchable ? accountCards(pickerBackends).filter(card => card.backend_key === backendKey) : [];
    },
    get accountId() { return accountId; },
    model(id) { return modelDisplayName(backendSnapshot?.available_models ?? [], id ?? current.model ?? backendSnapshot?.default_model_id ?? null); },
    async retry(turn, chosen) {
      if (turn !== this.latest || !view || !openedId) return;
      const selection = composerSelection?.backendKey === view.backend_key ? composerSelection : null;
      await send([{ piece: "text", text: continuation }], "queue", selection, undefined, {
        messageId: retryPrefix + mintSentMessageId(), expectedConversationId: openedId,
        retryAccountId: switchable ? chosen : null
      });
    }
  });
  const admittedMessageIds = $derived(new Set(reader?.pages.flatMap(page => page.items)
    .filter(item => item.kind === "row" && isMessageOutcomeRowKind(item.row_kind))
    .flatMap(item => item.kind === "row" && item.sender_message_id ? [item.sender_message_id] : []) ?? []));
  const refusedRowIds = $derived(new Set(reader?.pages.flatMap(page => page.items)
    .flatMap(item => item.kind === "row" && item.row_kind === "prompt_refused" && item.sender_message_id ? [item.sender_message_id] : []) ?? []));
  const loadedFromSequence = $derived(reader?.pages.find(page => page.scope.kind === "timeline")?.items[0]?.order.sequence ?? null);
  /** What the ledger holds for the conversation on screen, in the lens on screen. A send still
   *  in this tab, from this composer or Review, shows wherever the composer is, so it can be acted on. */
  const shownSentMessages = $derived(ledger.messages.filter(message => {
    if (message.fromServer && message.shownInLenses && !message.shownInLenses.includes(lens)) return false;
    if (!readOnly && !message.fromServer
      && (message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local))) return true;
    // Its row is on screen, so its copy waits here only for an answer from home.
    if (admittedMessageIds.has(message.messageId) && (isKnownFromItsRowOnly(message) || hasNoConversation(message))) return false;
    if (!readOnly && hasNoConversation(message)) return true;
    if (!admittedMessageIds.has(message.messageId) && isInEarlierHistory(message, loadedFromSequence)) return false;
    if (openedId !== null) return message.conversationId === openedId;
    return !message.fromServer && (message.conversationId === null || message.conversationId === awaitingConversation);
  }));
  // The ledger hears what the record says: the server's held and pending lists on each read
  // of the view, and which rows the transcript has drawn.
  $effect(() => {
    const snapshot = view;
    const drawn = admittedMessageIds;
    const target = ledger;
    if (snapshot === null) return;
    untrack(() => void target.apply({ kind: "view", conversationId: snapshot.conversation_id, drawn,
      held: snapshot.held_prompts, pending: snapshot.pending_messages,
      shownInLenses: prompt => heldPromptLenses(prompt, senderLabel) }));
  });
  $effect(() => {
    const id = openedId;
    const local = reader;
    const target = ledger;
    const drawn = admittedMessageIds;
    const refused = target.owner ? refusedRowIds : undefined;
    if (id === null || local === null || local.id !== id) return;
    const transcript = local.transcript;
    untrack(() => {
      void target.apply({ kind: "rows", conversationId: id, drawn, refused, transcript });
      const asking = target.messages.filter(message => drawn.has(message.messageId) && isKnownFromItsRowOnly(message));
      if (asking.length) void target.check(asking.map(message => message.messageId));
    });
  });
  // Messages the ledger sends by itself go out the way this page sends.
  $effect(() => ledger.useTransport(sendMessage));
  $effect(() => ledger.onAnswered((message, answer) => {
    const id = answer.conversation_id;
    if (id === null) return;
    // The live queue revision covers sends to an open conversation.
    // A first message made the conversation. It stays on screen until the page opens it.
    if (openedId === null && conversationId === null && message.request?.conversation_id === null) {
      awaitingConversation = id;
      // Home can remove that conversation before the page opens it.
      ledger.followUnread(id);
    }
  }));

  // A queued note describes traffic that a turn ending settles. A refusal or uncertainty
  // survives unrelated endings. Its own later receipt settles it.
  $effect(() => {
    if (!running && fateNote !== null && !fateNoteIsTerminal) fateNote = null;
  });

  /** What the system said about itself last time it was asked, as far as turns go.
   *
   * A turn stopping is when it has something to say that the rows do not carry. The
   * commands an agent reports arrive moments after its session starts, which is during its
   * first turn — so a conversation opened before that turn was told none, and only asking
   * again puts that right. It is the same read a reconnect does, on an occasion that has
   * already happened rather than on a clock.
   */
  let wasRunning = false;
  $effect(() => {
    const nowRunning = running;
    if (wasRunning && !nowRunning) {
      void refreshComposerCatalog();
    }
    wasRunning = nowRunning;
  });

  // The tail carries rows and delivery outcomes. Only the record carries queue
  // contents, the model at turn start and the details of an ask outside the window.
  let previousStatus: ConversationViewStatus | null = null;
  function followRecord(status: ConversationViewStatus, firstFrame: boolean): void {
    const previous = previousStatus;
    previousStatus = status;
    // The last unsubscribe can reset the queue revision without a new row.
    // Read the record once the subscription is live. Compare revisions only within it.
    if (firstFrame || !previous || previous.runtime_epoch !== status.runtime_epoch
      || previous.waiting_messages_revision !== status.waiting_messages_revision
      || (status.turn_key !== null && previous.turn_key !== status.turn_key)
      || previous.pending_permission?.source_sequence !== status.pending_permission?.source_sequence
      || previous.pending_user_input?.source_sequence !== status.pending_user_input?.source_sequence) {
      void refreshView();
    }
  }

  // The backend can publish commands during a turn. Refresh on open and at
  // turn end so the menu is ready before the first keystroke.
  let composerCatalog = $state<readonly ComposerCatalogEntry[]>([]);
  async function refreshComposerCatalog(requestedId: string | null = openedId): Promise<void> {
    if (requestedId === null) return;
    try {
      const entries = await readComposerCatalog(requestedId);
      if (openedId === requestedId) composerCatalog = entries;
    } catch {
      // An unavailable menu is an empty menu. Everything else on the screen still works,
      // and the next turn ending asks again.
    }
  }

  // The caller changed which conversation this is. That happens when a Ticket's link is
  // written, when New clears it, and on the first render.
  $effect(() => {
    const wanted = conversationId;
    if (wanted === untrack(() => openedId)) return;
    if (wanted === null) {
      closeStream();
      untrack(() => ledger.followUnread(openedId));
      selectConversation(null);
      opening = false;
      view = null;
      reader = null;
      void adoptUnopenedPersistence(persistenceKey);
      return;
    }
    void adopt(wanted);
  });

  async function adopt(id: string): Promise<void> {
    closeStream();
    selectConversation(id);
    awaitingConversation = null;
    ledger.followUnread(null);
    // The conversation and composer open while the outbox reads the saved line.
    opening = true;
    previousStatus = null;
    // A swipe back to this page opens the conversation at the line where it was read.
    viewAnchor=returningConversationAnchor(id);
    ({folds:viewFolds,tools:openTools}=openedRowsOf(id));
    view = null;
    reader = null;
    void ledger.check();
    await openConversation(id);
  }

  async function adoptUnopenedPersistence(storageKey: string): Promise<void> {
    await ledger.load();
    if (openedId !== null || conversationId !== null || persistenceKey !== storageKey) return;
    theRecordHasBeenRead();
    void ledger.check();
  }

  function closeStream(): void {reader?.close();reader=null;}

  /** Ask the record which of the messages without a drawn row it has rows for, and where. */
  async function reconcileReceipts(local:Pick<ConversationViewReader,"id"|"receipts">,isCurrent=()=>reader===local):Promise<void>{
    const target = ledger;
    // The reader publishes rows before Svelte runs the ledger effect.
    const drawn = admittedMessageIds;
    const ids = target.receiptCandidates(local.id).filter(id => !drawn.has(id));
    for (let offset = 0; offset < ids.length; offset += 64) {
      // A replacement reader cancels this request and reconciles its own snapshot.
      const receipts = await local.receipts(ids.slice(offset, offset + 64)).catch(error => {
        if (!isCurrent()) return null;
        throw error;
      });
      if (!receipts || !isCurrent()) return;
      await target.takeReceipts(receipts.receipts);
    }
  }
  let receiptsAgain:ReturnType<typeof setTimeout>|undefined;
  /** A quiet conversation has no later frame that would ask again after a failed read. */
  function followReceipts(local:ConversationViewReader):void{
    clearTimeout(receiptsAgain);
    void reconcileReceipts(local).catch(()=>{
      if(reader!==local)return;
      clearTimeout(receiptsAgain);
      receiptsAgain=setTimeout(()=>{if(reader===local)followReceipts(local);},ASK_FIRST_WAIT_MILLISECONDS);
    });
  }
  /** The conversation whose open failed at its tail. The reader keeps retrying on its own, and
   *  opening the pane can replace it, so the first good snapshot of any reader of that
   *  conversation is the end of that open, as if it had never failed. */
  let openAwaitingTail:string|null=null;
  function finishOpen(local:ConversationViewReader):void{
    openAwaitingTail=null;
    void reconcileReceipts(local).then(()=>{if(reader===local)theRecordHasBeenRead();}).catch(()=>undefined);
  }
  /** One cancellable reader per selected lens and visible transcript demand. */
  function attachReader(id:string,transcript=documentIsVisible&&conversationState!=="rest",useKept=true):ConversationViewReader{
    // Read before closing: a closed reader forgets its status.
    replacedReader=reader===null?null:{id:reader.id,status:statusForAsks(reader,replacedReader)};
    closeStream();
    let lastCoverage=-1;
    const local=new ConversationViewReader(id,lens,transcript,frame=>{
      if(reader!==local)return;
      // The kept window could not be brought up to date: read it again from nothing.
      if(local.keptWindowRefused){const next=attachReader(id,local.transcript);void next.connect().catch(()=>{if(reader===next)connectionTrouble=true;});return;}
      connectionTrouble=local.trouble;
      if(!local.trouble&&openAwaitingTail===id)finishOpen(local);
      if(local.status && frame)followRecord(local.status, frame === "first");
      if(local.coverage!==lastCoverage){
        lastCoverage=local.coverage;
        followReceipts(local);
      }
    },viewAnchor,viewFolds,openTools,useKept);
    reader=local;
    return local;
  }
  // A tab that comes back reconnects its socket before the tail can say what changed while
  // it was away, so a kept window would appear stale and then grow. It reads afresh.
  let lastVisible=false;
  $effect(()=>{
    const selectedLens=lens;
    const visible=documentIsVisible;
    const returning=visible&&!lastVisible;
    lastVisible=visible;
    const opened=conversationState!=="rest";
    const currentReader=untrack(()=>reader);
    if(currentReader===null)return;
    // Returning to the dock keeps a transcript already read, so opening again draws it at
    // once instead of reconnecting and redrawing it. The viewport holds its place at rest
    // and places it when the conversation opens; owner reads still wait for the open state.
    const transcript=visible&&(opened||currentReader.transcript);
    if(currentReader.lens===selectedLens&&currentReader.transcript===transcript)return;
    const next=untrack(()=>attachReader(currentReader.id,transcript,!returning));
    void next.connect().catch(()=>{if(reader===next)connectionTrouble=true;});
  });
  async function openConversation(id: string): Promise<void> {
    if(openedId!==id)return;
    opening=true;
    // The record supplies the queue and controls even if the socket never opens.
    // It has no revision shared with the feed, so the first frame still checks the gap.
    // The receipts come first too, or the first rows would show with old sends after them.
    await Promise.all([refreshView(id),reconcileReceipts({id,receipts:ids=>readMessageReceipts(id,ids)},()=>openedId===id).catch(()=>undefined)]);
    if(openedId!==id)return;
    const local=attachReader(id);
    try{
      try{await local.connect();}
      catch{if(reader===local)openAwaitingTail=id;return;}
      if(reader!==local)return;
      await reconcileReceipts(local);
      if (reader !== local) return;
      theRecordHasBeenRead();
      connectionTrouble=false;
    }catch(error){
      if(reader===local)reportOpenError(error);
    }finally{if(openedId===id)opening=false;}
  }

  function reportOpenError(error: unknown): void {
    if(error instanceof ConversationWireError&&error.status===404)theRecordHasBeenRead();
    else if(error instanceof ConversationWireError&&error.status===0)connectionTrouble=get(connectionStatus)==="connected";
    else{errorNote=sentenceFor(error);connectionTrouble=true;}
  }

  /** The record has answered, so the messages brought back from before the page reloaded
   *  can be told what became of them.
   *
   * Everything the record turned out to have has already stopped being drawn — the rows
   * take those away themselves — so whatever is still here is something the record does
   * not have, and that is the point at which it is true to say nobody ever said whether it
   * arrived. Not one moment before: a browser that announces the uncertainty on its way to
   * looking puts a frightening sentence on a message that is about to turn out fine.
   */
  function theRecordHasBeenRead(): void {
    void ledger.apply({ kind: "record_read", conversationId: openedId });
  }

  // One read in flight and one follow-up for facts that arrived after it started.
  let viewBeingRead: {conversationId:string;done:Promise<void>}|null=null;
  let viewReadDirty=false;
  function refreshView(requestedId:string|null=openedId):Promise<void>{
    if(requestedId===null||openedId!==requestedId)return Promise.resolve();
    if(viewBeingRead?.conversationId===requestedId){viewReadDirty=true;return viewBeingRead.done;}
    const read=async()=>{
      do{
        viewReadDirty=false;
        try {
          const refreshed = await readConversation(requestedId);
          if (openedId === requestedId) {
            // An acknowledgement can overtake this read.
            refreshed.owner_read_through_sequence = Math.max(refreshed.owner_read_through_sequence, readThrough);
            if (view === null) void refreshComposerCatalog(requestedId);
            queueError = null;
            view = refreshed;
          }
        } catch (error) {
          if (openedId === requestedId && view === null) {
            if (error instanceof ConversationWireError && (error.status === 404 || error.status === 0)) reportOpenError(error);
            else queueError = sentenceFor(error);
          }
        }
      }while(viewReadDirty&&openedId===requestedId);
    };
    const entry={conversationId:requestedId,done:read()};viewBeingRead=entry;
    void entry.done.finally(()=>{if(viewBeingRead===entry)viewBeingRead=null;});
    return entry.done;
  }

  function sentenceFor(error: unknown): string {
    if (error instanceof ConversationWireError) return error.message;
    const problem = inPlainWords(error);
    return problem instanceof Error ? problem.message : String(problem);
  }

  async function send(
    content: SentMessagePiece[],
    mode: PromptDeliveryMode,
    runSelection: RunSelection | null,
    displayMessageId?: string,
    sendContext?: ComposerSendContext & { retryAccountId?: string | null },
    reconcilesSequence?: number,
    /** Ordinary chat releases the draft when the ledger has a recoverable copy. */
    fromComposer = false
  ): Promise<ConversationSendOutcome> {
    if (readOnly) return "refused";
    if (sendContext?.destination && (sendContext.destination.kind !== uploadOwner?.kind || sendContext.destination.id !== uploadOwner?.id)) {
      errorNote = "This pending message belongs to another destination. Return it to the original composer.";
      return "refused";
    }
    errorNote = null;
    fateNote = null;
    // The destination is taken at the press, so a send that waits below goes where it was typed.
    const target = ledger;
    const conversationTarget = sendContext ? sendContext.expectedConversationId
      : sendOwner ? openedId ?? conversationId : started ? openedId : null;
    // Include any older sends from this tab in the order decision.
    if (!target.ready) await target.load();
    const sentAtUnixMilliseconds = sendContext?.sentAtUnixMilliseconds ?? Date.now();
    const messageId = sendContext?.messageId ?? mintSentMessageId(sentAtUnixMilliseconds);
    const { content: _sentContent, ...body } = sendBodyFor({
      message: { content, senderLabel, mode, messageId, sentAtUnixMilliseconds, reconcilesSequence },
      runsNow, selection: runSelection, conversationId: conversationTarget
    });
    const request = { ...body, ...sendContext?.answers };
    if (sendContext?.retryAccountId) request.account_id = sendContext.retryAccountId;
    // A send behind one still in the destination's line waits its turn, so the order holds.
    const waits = fromComposer || target.lineIsBusy;
    const refusal = await target.submit({
      messageId, ...(displayMessageId ? { displayMessageId } : {}), restored: false, conversationId: conversationTarget,
      request, content, senderLabel, mode, sentAtUnixMilliseconds,
      queueWhilePending: sendContext?.queueWhilePending ?? (mode === "queue" && running),
      ...(runSelection === null ? {} : { runSelection }),
      ...(sendContext?.uploads?.length ? { uploads: sendContext.uploads } : {}),
      ...(sendContext?.attempt ? { composerAttempt: sendContext.attempt } : {}),
      fate: { kind: "waiting" }
    }, !waits, sendMessage);
    if (refusal) {
      errorNote = refusal;
      return "refused";
    }
    const repliedIn = conversationTarget ?? openedId ?? conversationId;
    if (repliedIn) repliedOnItsPage(repliedIn);
    if (waits) {
      void target.pump();
      return "accepted";
    }
    const fate = target.find(messageId)?.fate;
    if (fate?.kind === "refused") return "refused";
    return fate?.kind === "uncertain" || fate?.kind === "no_answer" ? "uncertain" : "accepted";
  }

  /** A refused message can take a new account from the box. A choice that names no account keeps the
   *  account of the message: another one can mean another bill. A cloud computer has only one. */
  function selectionToSendAgain(message: SentMessage, pinned: string | null): RunSelection | null {
    const sent = message.runSelection ?? null;
    if (message.fate.kind !== "refused" || composerSelection === null) return sent;
    if (pinned !== null) return switchable && composerSelection.accountId !== undefined ? composerSelection : sent;
    if (composerSelection.accountId !== undefined || sent?.accountId === undefined
      || sent.backendKey !== composerSelection.backendKey || startValues?.runs_on_first_account) return composerSelection;
    return { ...composerSelection, accountId: sent.accountId };
  }

  /** Try again on a message that has no settled answer, or one the server refused. Home is
   *  asked first. A refusal sends the words again as a new message from the same bubble; a
   *  send that never got an answer goes again under its own id, which home does not repeat. */
  async function sendTheseWordsAgain(messageId: string): Promise<void> {
    const target = ledger;
    if (!sendOwner || readOnly || !target.find(messageId)) return;
    const currentDestination = () => conversationId ?? openedId;
    const startingDestination = currentDestination();
    // A second press while the first waits for Regular Staff or is still going would send the words twice.
    await pressOnce(`send-again:${messageId}`, async () => { try {
      await reachRegularStaff(NOT_SENT_UNREACHABLE);
      // A refusal that rules out Try again stops here.
      const message = await target.checkBeforeSendingAgain(messageId);
      if (!message || readOnly || target !== ledger) return;
      if (message.fate.kind === "refused" || message.fate.kind === "uncertain") {
        // A message without a conversation goes to the chat that is open now.
        const pinned = message.conversationId === null ? currentDestination() : message.request?.conversation_id ?? null;
        if ((pinned !== null && pinned !== currentDestination()) || startingDestination !== currentDestination()) {
          errorNote = "This message belongs to an earlier conversation.";
          return;
        }
        // Keep the original until the replacement has a saved copy.
        const pieces = requestContent(message);
        const away = (await send(pieces, message.mode,
          selectionToSendAgain(message, pinned), message.displayMessageId ?? message.messageId,
          { messageId: mintSentMessageId(), expectedConversationId: pinned, uploads: messageUploads(message), answers: retryAnswers(message.request) })) !== "refused";
        if (away) await target.apply({kind: "remove", messageId});
        return;
      }
      if (message.fate.kind === "no_answer" || message.fate.kind === "checking") await target.post(messageId, sendMessage);
    } catch (error) {
      errorNote = sentenceFor(error);
    } });
  }

  function stopDrawing(messageId: string): Promise<boolean> {
    return ledger.apply({ kind: "remove", messageId });
  }

  async function stop(): Promise<void> {
    if (readOnly || openedId === null) return;
    try {
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      await interruptConversation(openedId);
      void refreshView();
    } catch (error) {
      errorNote = sentenceFor(error);
    }
  }

  /** Throw away a message that is still waiting for the agent.
   *
   * The record is what takes the copy off the screen: a discarded message gets its own
   * row, and this browser stops drawing anything the record has a row for. So there is
   * nothing to undo here if the answer is no — the message has already run, and its row
   * is on its way.
   */
  async function discard(heldPromptId: string, operationId?: string, origin = openedId): Promise<boolean> {
    if (readOnly || origin === null) return false;
    errorNote = null;
    try {
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      const { discarded } = await discardHeldPrompt(origin, heldPromptId, operationId);
      if (origin === openedId) void refreshView();
      return discarded;
    } catch (error) {
      // Only a receipt for this operation can release a saved edit.
      if (operationId) throw error;
      if (origin === openedId) errorNote = sentenceFor(error);
      return false;
    }
  }

  async function promote(heldPromptId: string, mode: "send_now" | "steer"): Promise<void> {
    if (readOnly || openedId === null) return;
    errorNote = null;
    try {
      await reachRegularStaff(NOT_SENT_UNREACHABLE);
      const promotedMessageId = view?.held_prompts.find(
        (held) => held.held_prompt_id === heldPromptId
      )?.sender_message_id ?? null;
      const result = await promoteHeldPrompt(openedId, heldPromptId, mode);
      if (result.promoted && (result.fate === "started" || result.fate === "injected") && promotedMessageId !== null) {
        await ledger.apply({ kind: "answer", messageId: promotedMessageId, answer: { fate: result.fate, conversation_id: openedId } });
      }
      if (result.promoted && (result.fate === "refused" || result.fate === "uncertain")) {
        fateNote = fateSentence(result);
        fateNoteIsTerminal = true;
        fateNoteMessageId = promotedMessageId;
      }
      await withinScreenWait(refreshView());
    } catch (error) {
      errorNote = sentenceFor(error);
    }
  }

  async function answer(optionId: string): Promise<void> {
    const askId = ask?.askId;
    if (readOnly || busy || !permissionAvailable || askId === undefined || openedId === null) return;
    if (answeredPermissionAsk === askId) return;
    askNoteKey = `permission:${askId}`;
    askNote = null;
    askNoteSaved = null;
    busy = true;
    try {
      const pressedIn = openedId;
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      // An answer that waited goes only to the ask it was pressed on.
      if (openedId !== pressedIn || ask?.askId !== askId) return;
      const { fate } = await answerPermissionAsk(pressedIn, askId, optionId);
      askNoteSaved = fate === "saved" ? "answer" : null;
      askNote = fate !== "refused"
        ? null
        : "The backend did not take that answer. Cancelling the turn always works.";
      if (fate !== "refused") {
        answeredPermissionAsk = askId;
        answeredOnItsPage(askId);
      }
      void refreshView();
    } catch (error) {
      askNote = sentenceFor(error);
    } finally {
      busy = false;
    }
  }

  async function submitUserInput(answers: UserInputAnswers): Promise<boolean> {
    const requestId = userInput?.requestId;
    if (readOnly || busy || !userInputAvailable || requestId === undefined || openedId === null) return false;
    if (answeredUserInput === requestId) return false;
    askNoteKey = `user_input:${requestId}`;
    askNote = null;
    askNoteSaved = null;
    busy = true;
    try {
      const pressedIn = openedId;
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      // Answers that waited go only to the question they were given for.
      if (openedId !== pressedIn || userInput?.requestId !== requestId) return false;
      const { fate } = await answerUserInput(pressedIn, requestId, answers);
      askNoteSaved = fate === "saved" ? "answer" : null;
      askNote = fate !== "refused"
        ? null
        : "The backend did not take those answers. Try again or stop the turn.";
      if (fate !== "refused") {
        answeredUserInput = requestId;
        answeredOnItsPage(requestId);
      }
      void refreshView();
      return fate !== "refused";
    } catch (error) {
      askNote = sentenceFor(error);
      return false;
    } finally {
      busy = false;
    }
  }

  /** Decline the whole question. Distinct from stopping the turn: the turn runs on and the
   *  backend hears a decline. Offered only when the request says the backend can take one. */
  async function submitUserInputDecline(): Promise<boolean> {
    const requestId = userInput?.requestId;
    if (readOnly || busy || !userInputAvailable || requestId === undefined || openedId === null) return false;
    if (answeredUserInput === requestId) return false;
    askNoteKey = `user_input:${requestId}`;
    askNote = null;
    askNoteSaved = null;
    busy = true;
    try {
      const pressedIn = openedId;
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      if (openedId !== pressedIn || userInput?.requestId !== requestId) return false;
      const { fate } = await declineUserInput(pressedIn, requestId);
      askNoteSaved = fate === "saved" ? "decline" : null;
      askNote = fate !== "refused"
        ? null
        : "The backend did not take that decline. Try again or stop the turn.";
      if (fate !== "refused") {
        answeredUserInput = requestId;
        answeredOnItsPage(requestId);
      }
      void refreshView();
      return fate !== "refused";
    } catch (error) {
      askNote = sentenceFor(error);
      return false;
    } finally {
      busy = false;
    }
  }

  /** New is the caller's to define, because what it means depends on what owns the
   *  conversation. All this does is let go of the one on screen once they have. */
  async function newConversation(): Promise<void> {
    if (readOnly || onNewConversation === undefined) return;
    try {
      const retained = await onNewConversation();
      if (retained) {
        fateNote = 'The Manager recovered its existing conversation. Its history remains available.';
        fateNoteIsTerminal = true;
        fateNoteMessageId = null;
        errorNote = null;
        return;
      }
    } catch (error) {
      errorNote = sentenceFor(error);
      return;
    }
    closeStream();
    // Leave saved sends under the conversation where they were attempted.
    awaitingConversation = null;
    selectConversation(null);
    void adoptUnopenedPersistence(persistenceKey);
    view = null;
    reader = null;
    fateNote = null;
    errorNote = null;
    askNote = null;
    askNoteSaved = null;
  }

  /** Read the record again, and tell whatever is waiting on it what the record said.
   *
   * Reading and being told are one thing rather than two. A copy brought back from before
   * the page reloaded says nothing while it waits for the record, so a read that stops
   * short leaves it waiting for a read that has already happened.
   *
   * A conversation switched away from part-way through loses its say: the trouble mark and
   * the telling both belong to the reader that is still the current one.
   */
  function readTheRecordAgain(): void {
    const reconnectingStream = reader;
    const reconnectingId = openedId;
    if (reconnectingId === null || opening) return;
    if (reconnectingStream === null) {
      // The first read never got through, so there is no reader here to reconnect. Opening
      // is that same read from the start, and it is the one path for coming back to a
      // conversation — including a tab that came back before the server did.
      void openConversation(reconnectingId);
      return;
    }
    const stillTheCurrentReader = (): boolean =>
      reader === reconnectingStream && openedId === reconnectingId;
    reconnectingStream.connect().then(
      async () => {
        if (!stillTheCurrentReader()) return;
        await reconcileReceipts(reconnectingStream);
        if (stillTheCurrentReader()) theRecordHasBeenRead();
      },
      () => {
        if (stillTheCurrentReader()) connectionTrouble = true;
      }
    );
  }


  onMount(() => {
    if (conversationId === null) void adoptUnopenedPersistence(persistenceKey);
    // App recovery also repairs a transcript whose own stream stalled silently.
    // Unknown sends still need receipt recovery when their transcript is not visible.
    // Each socket that becomes ready, the first included, reads the record again. A reader is
    // already subscribing again by itself and this joins that, and a first read that failed
    // before the socket was ready opens the conversation again.
    const stopWatchingTheConnection = onConnected(() => {
      if (errorNote === NOT_SENT_UNREACHABLE || errorNote === NOT_DONE_UNREACHABLE) errorNote = null;
      if (askNote === NOT_DONE_UNREACHABLE) askNote = null;
      void ledger.check();
      const transcriptIsVisible = documentIsVisible && conversationState !== "rest";
      if (!transcriptIsVisible && !shownSentMessages.some(isWaitingOnTheRecord)) return;
      readTheRecordAgain();
    });
    const onVisible = (): void => {
      if (document.visibilityState !== "visible") return;
      void ledger.check();
      if (reader?.loading) void refreshView();
      // Coming back to the tab is the same read as opening it: what has happened since
      // the row this reader holds?
      readTheRecordAgain();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopWatchingTheConnection();
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(receiptsAgain);
      closeStream();
    };
  });
</script>

{#each executorAnswers as record (record.answerId)}
  <p class="executor-answer-status" data-executor-answer-status role="status">{record.sentence}</p>
{/each}
<ConversationPane
  bind:this={pane}
  onPreviewRunSelection={(selection) => { composerSelection = selection; }}
  title={title ?? null}
  subtitle={subtitle ?? null}
  roleLabel={uploadOwner?.kind === "chief" ? "Chief" : (historyOwner ?? uploadOwner)?.kind === "manager" ? "Manager" : "Worker"}
  conversationId={openedId ?? ""}
  {backendKey}
  {accountId}
  runsOnFirstAccount={startValues?.runs_on_first_account === true}
  {accountLine}
  onSaveAccount={onSaveAccount ? (next) => void chooseNextAccount(next) : undefined}
  machineId={destinationMachineId ?? null}
  conversationExists={started}
  backends={pickerBackends}
  workspaceFolder={view?.workspace_path_policy === "executor_default"
    ? `Regular Staff workspace on ${destinationName}` : view?.workspace_folder ?? null}
  {reader}
  transcriptLoading={ownerLoading || opening || (reader?.loading === true && reader.status === null)}
  bind:viewAnchor
  draftKey={persistenceKey}
  uploadDestination={uploadOwner ? {...uploadOwner, expected_conversation_id: started || userInput ? openedId : null} : null}
  transcriptVisible={documentIsVisible}
  {rows}
  {visibleRows}
  outgoingMessages={shownSentMessages}
  sentMessages={ledger}
  supportsSteer={view?.supports_steer ?? false}
  ownSenderLabel={senderLabel}
  {running}
  {ask}
  {userInput}
  askNote={permissionNote}
  {userInputNote}
  {permissionAvailable}
  {userInputAvailable}
  {activityUncertain}
  {cloudLine}
  {destinationName}
  {current}
  readError={pickerReadError}
  onRetryModelChoices={pickerTicketId === null ? undefined : retryScopedChoices}
  models={backendSnapshot?.available_models ?? []}
  effortOptions={backendSnapshot?.reasoning_effort_options ?? []}
  composerCatalog={composerCatalog}
  startsOnModel={startValues?.model ?? null}
  startsOnReasoningEffort={startValues?.reasoning_effort ?? null}
  bind:conversationState
  {waitingOnPage}
  {answerShowsOnPage}
  fateNote={visibleFateNote}
  errorNote={errorNote ?? queueError ?? pickerReadError}
  {connectionTrouble}
  {readOnly}
  {readOnlyNotice}
  {historyOwner}
  {pastConversations}
  pastConversationsLabel={`${label} conversation`}
  bind:selectedPastConversationId
  {workerSetup}
  {runningCommand}
  ownerReadThroughSequence={readThrough}
  bind:lens={() => lens, selectLens}
  composerPlaceholder={composerPlaceholder
    ?? (started ? `Message ${label}...` : "Send the first message to start it...")}
  onSend={(content, mode, runSelection, context) => send(content, mode, runSelection, undefined, context, undefined, true)}
  onStop={() => void stop()}
  onAnswer={(optionId) => void answer(optionId)}
  onSubmitUserInput={submitUserInput}
  onDeclineUserInput={submitUserInputDecline}
  onCancelTurn={() => void stop()}
  onDiscardHeldPrompt={discard}
  onPromoteHeldPrompt={(heldPromptId, mode) => promote(heldPromptId, mode)}
  onStopDrawingHeldPrompt={(senderMessageId) => void stopDrawing(senderMessageId)}
  onSendHeldPromptAgain={(senderMessageId) => sendTheseWordsAgain(senderMessageId)}
  onNewConversation={() => void newConversation()}
  emptyState={beforeThereIsAConversation}
  showRunPicker={started || emptyState === undefined}
/>

<!-- Named apart from the prop it renders: a snippet takes the name it is declared with,
     so calling this one emptyState too would shadow the prop and render itself. -->
{#snippet beforeThereIsAConversation()}
  {#if !started && emptyState}
    {@render emptyState()}
  {:else if !emptyState && !readOnly && nothingSaidYet}
    <!-- B8: an empty conversation says so in one system line, centred in the empty area
         over the composer in its usual place. The first message takes it away. -->
    <div class="conversation-empty" data-conversation-empty data-conversation-empty-bare>
      <SystemLine align="center">No messages yet</SystemLine>
    </div>
  {/if}
{/snippet}

<style>
  .conversation-empty { display: flex; align-items: center; justify-content: center; flex: 1 0 auto; align-self: stretch; }
</style>
