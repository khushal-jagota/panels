<script lang="ts">
  /** Preserve the visible row when the browser does not anchor a prepend.
   * Entry and accepted sends retain their destination until presentation is ready.
   * Layout preserves the newest line or a held target without travel. Only actual
   * arriving stream text funds line travel, so a relayout cannot replay a backlog.
   */
  import { flushSync, onMount, tick, untrack, setContext, type Snippet } from "svelte";
  import type { ConversationJump } from "./viewportConfiguration";
  import ProjectedTranscript from '../view/ProjectedTranscript.svelte';
  import type {ConversationViewReader,ViewReaderAnchor} from '../../../lib/conversation/view/reader.svelte';
  import ConversationTranscript from "../ConversationTranscript.svelte";
  import { conversationMotion, CONVERSATION_MOVE_MS } from "../../../lib/conversation/surfaceMotion";
  import { DOCK_TRANSITION_END } from "../../../lib/conversation/layout/dock";
  import type { ConversationState } from "../../../lib/conversation/conversationState";
  import type { ConversationLens } from "../../../lib/conversation/lens";
  import type { SentMessage } from "../../../lib/conversation/sentMessages/fate";
  import type { TranscriptRow } from "../../../lib/conversation/transcript";
  import type {
    BackendModel,
  } from "../../../lib/conversation/wire";
  import { INITIAL_TRANSCRIPT_ROWS, TRANSCRIPT_ROWS_PER_FRAME, ENTRY_PRESENTATION_WAIT_MS, REPLY_LINE_MOVE_MS, SENT_MESSAGE_TOP_GAP_PIXELS, TEXT_RESTORATION_WAIT_MS } from "./viewportConfiguration";
  import { demandVisibleContent } from "../../../lib/visibleContent";
  import { isMessageRow, type Navigation, type ThreadController } from './threadController.svelte';
  import { restorationWait } from './restorationWait';
  import { watchFocusMotion } from "./focusMotion";
  import { threadGeometry, retirementGeometry, type ThreadReading } from "./threadGeometry";
  import { copyViewReaderAnchor } from '../../../lib/conversation/view/copyAnchor';
  import { conversationTextPresentations, TextPresentationRegistry } from '../../../lib/conversation/view/textPresentation';
  import { releaseTextRestoration, type TextRestorationPlacement, type LatestPlacementIntent } from './placement';
  import { presentationReady, streamArrivalBudget, streamTravelFits } from "./placement";

  let {
    controller,
    conversationId,
    ownerReadThroughSequence = 0,
    placementReady = $bindable(false),
    entryPresentationPending = $bindable(true),
    rows,
    visibleRows,
    lens,
    outgoingMessages,
    withdrawnDisplayIds = new Set<string>(),
    onStopDrawingMessage,
    onSendAgain,
    models,
    ownSenderLabel,
    activityUncertain = false,
    destinationName,
    conversationState,
    emptyState,
    reader = null,
    viewAnchor = $bindable(null),
    jump = $bindable(null)
  }: {
    reader?: ConversationViewReader | null;
    viewAnchor?: ViewReaderAnchor | null;
    controller: ThreadController;
    conversationId: string;
    ownerReadThroughSequence?: number;
    placementReady?: boolean;
    entryPresentationPending?: boolean;
    rows: readonly TranscriptRow[];
    visibleRows: readonly TranscriptRow[];
    lens: ConversationLens;
    outgoingMessages: readonly SentMessage[];
    withdrawnDisplayIds?: ReadonlySet<string>;
    onStopDrawingMessage?: (messageId: string) => Promise<void> | void;
    onSendAgain?: (messageId: string) => Promise<void> | void;
    models: readonly BackendModel[];
    ownSenderLabel: string | null;
    activityUncertain?: boolean;
    destinationName?: string;
    conversationState: ConversationState | null;
    emptyState?: Snippet;
    /** The way back to the newest line while the reader is away from it, for the pane to
     *  draw in the composer stack's status slot (never over the transcript), or null. */
    jump?: ConversationJump | null;
  } = $props();

  let threadElement = $state<HTMLDivElement | null>(null);
  let contentElement = $state<HTMLDivElement | null>(null);
  let reservedSpaceElement = $state<HTMLDivElement | null>(null);
  // This is the entire tail, including the former external flex gap.
  let reservedSpacePixels = $state(0);
  let retainedTopInset = $state<number | null>(null);
  let tailGap = $state(0);
  const latestIntent = $derived(controller.latest);
  const latestPending = $derived(latestIntent !== null);
  let retirementOwner: object | null = null;
  let correctingRetirement = false;
  function actualNewestIsHeld(): boolean {
    return reader === null || reader.pages.some(page => page.scope.kind === 'timeline' && page.newer === null);
  }

  /** One synchronous geometry transaction, before the browser can paint a clamp. */
  function retireReplySpace(thread: HTMLDivElement, normalizeInset = true, latestFrame = false): void {
    if ((!controller.history && !latestFrame) || latestPending && !latestFrame || retirementOwner === null || !canMeasure() || opening()) return;
    if (reservedSpacePixels === 0 && retainedTopInset === null) return;
    const owner = retirementOwner;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    const viewport = thread.getBoundingClientRect();
    const row = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')]
      .find(node => node.getBoundingClientRect().bottom > viewport.top && node.getBoundingClientRect().top < viewport.bottom);
    const key = row?.dataset.conversationViewKey ?? row?.dataset.conversationSourceKey;
    const text = key ? textPresentations.capture(key, viewport) : undefined;
    const before = text && key ? textPresentations.measure(key, text) : null;
    const anchorTop = before?.kind === 'ready' ? before.rect.top : row?.getBoundingClientRect().top;
    const style = getComputedStyle(thread);
    const topInset = Number.parseFloat(style.paddingTop) || 0;
    const ordinaryInset = geometry.gap();
    const plan = retirementGeometry(thread.scrollTop, thread.clientHeight, geometry.baseHeight(), reservedSpacePixels,
      normalizeInset && retainedTopInset !== null ? ordinaryInset - topInset : 0);
    if (!plan || owner !== retirementOwner || thread !== threadElement) return;
    correctingRetirement = true;
    try {
      if (plan.insetDelta !== 0) {
        retainedTopInset = null;
        thread.style.paddingTop = `${topInset + plan.insetDelta}px`;
      }
      if (reservedSpaceElement) {
        reservedSpaceElement.style.height = `${plan.tail}px`;
        reservedSpaceElement.style.marginTop = `${-geometry.gap()}px`;
      }
      reservedSpacePixels = plan.tail;
      // Force layout first: native anchoring can already pay all of this correction.
      thread.getBoundingClientRect();
      const after = text && key ? textPresentations.measure(key, text) : null;
      const afterTop = after?.kind === 'ready' ? after.rect.top : row?.getBoundingClientRect().top;
      // The line the reader was reading stays where it was. Without one, the plan's own place.
      const target: ThreadTarget = anchorTop !== undefined && afterTop !== undefined
        ? { kind: 'kept', nowAt: afterTop, wantedAt: anchorTop } : { kind: 'stood', scrollTop: plan.top };
      const wanted = resolveTarget(thread, target);
      if (owner === retirementOwner && wanted >= 0 && wanted <= thread.scrollHeight - thread.clientHeight + .01) place(thread, target);
    } finally { correctingRetirement = false; controller.wrote(thread.scrollTop); }
  }
  let newestLineOutOfSight = $state(false);
  // Latest points down, so a newest line above the view does not call for it.
  let newestLineBelowTheView = $state(false);
  let distanceToEnd = $state(0);
  let viewportHeight = $state(0);
  let lastRowClipped = $state(false);
  /** Whether the thread is scrolled to its very top, where there is nothing above to fade. */
  let atTheTop = $state(true);
  let belowCount = $state(0);
  const newerHistory = $derived(reader?.pages.some(page => page.scope.kind === "timeline" && page.newer !== null) ?? false);
  const newerThanUnplacedAnchor = $derived.by(() => {
    const anchor = viewAnchor;
    return !placementReady && anchor !== null && !anchor.following && (reader?.pages.some(page =>
      page.scope.kind === 'timeline' && page.items.some(item =>
        item.order.sequence > anchor.order.sequence || item.order.sequence === anchor.order.sequence && item.order.slot > anchor.order.slot)) ?? false);
  });
  let newestLineBottomPixels = 0;
  let conversationOnScreen: string | null = null;
  let stateOnScreen: ConversationState | null = null;
  let stateHasBeenDrawn = false;
  /**
   * Whether the thread has a place. An unplaced thread is hidden, and nothing reads, holds or
   * moves its position. The open places it and only then shows it.
   * - unplaced: hidden. The open places it.
   * - provisional: shown at the newest line while its tail still presents. The open places it again.
   * - recovering: hidden. A failed restoration places it at the newest line.
   * - placed: shown at its place.
   */
  let threadPlacedState: 'unplaced' | 'provisional' | 'recovering' | 'placed' = 'unplaced';
  function setThreadPlacedState(state: typeof threadPlacedState): void {
    threadPlacedState = state;
    placementReady = state === 'provisional' || state === 'placed';
  }
  /** The open has not landed yet. */
  function opening(): boolean { return threadPlacedState === 'unplaced' || threadPlacedState === 'provisional'; }
  function placed(): boolean { return threadPlacedState === 'placed'; }
  let readerOnScreen: ConversationViewReader | null = null;
  let dirty = false;
  let queued = false;
  let disposed = false;
  let generation = 0;
  const textPresentations = new TextPresentationRegistry(() => requestReconciliation());
  setContext(conversationTextPresentations, textPresentations);
  let textRestoration: TextRestorationPlacement | null = null;
  let restorationTimer: ReturnType<typeof restorationWait> | null = null;
  let timedRestoration: TextRestorationPlacement | null = null;
  function stopRestorationWait(): void {
    restorationTimer?.stop();
    restorationTimer = null;
    timedRestoration = null;
  }
  function fallBackRestoration(): void {
    const operation = textRestoration;
    if (!operation || operation.reader !== reader) return;
    // Retire the saved target before any asynchronous newest admission.
    // Clearing this operation makes each saved attempt terminal exactly once.
    void jumpToTheNewestLine(null, 'restoration-fallback', operation.attempt);
  }
  function syncRestorationWait(): void {
    const operation = textRestoration;
    if (!operation || reader?.restorationOutcome !== 'pending') {
      stopRestorationWait();
      return;
    }
    if (timedRestoration !== operation) {
      stopRestorationWait();
      timedRestoration = operation;
      restorationTimer = restorationWait(TEXT_RESTORATION_WAIT_MS, () => {
        if (textRestoration !== operation || operation.reader !== reader || operation.attempt !== reader?.restorationAttempt) return;
        reader?.failTextRestoration(operation.anchor.key);
        fallBackRestoration();
      });
    }
    restorationTimer?.active(document.visibilityState !== 'hidden' && conversationState !== 'rest');
  }
  function cancelTextRestoration(): void {
    stopRestorationWait();
    releaseTextRestoration(textRestoration);
    textRestoration = null;
    reader?.cancelRestoration();
  }
  function alignSavedText(thread: HTMLDivElement): boolean {
    const operation = textRestoration;
    if (!operation || operation.reader !== reader || operation.attempt !== (reader?.restorationAttempt ?? 0) || !operation.anchor.content) return false;
    if (reader?.restorationOutcome === 'failed' || reader?.restorationOutcome === 'unavailable') {
      fallBackRestoration();
      return false;
    }
    const location = operation.anchor.content;
    if (!operation.demand && reader?.restorationOutcome === 'pending') {
      operation.demand = textPresentations.demand(operation.anchor.key, location);
      operation.unsubscribe = operation.demand?.subscribe(requestReconciliation) ?? null;
    }
    let state = operation.demand?.read() ?? textPresentations.measure(operation.anchor.key, location);
    if (state.kind === 'pending' && !operation.demand) {
      operation.demand = textPresentations.demand(operation.anchor.key, location);
      operation.unsubscribe = operation.demand?.subscribe(requestReconciliation) ?? null;
      state = operation.demand?.read() ?? state;
    }
    if (state.kind === 'failed' || state.kind === 'unavailable') {
      reader?.failTextRestoration(operation.anchor.key, state.kind === 'unavailable');
      fallBackRestoration();
      return false;
    }
    if (state.kind !== 'ready') return false;
    const savedLine: ThreadTarget = { kind: 'kept', nowAt: state.rect.top, wantedAt: thread.getBoundingClientRect().top + location.lineOffset };
    const wantedTop = resolveTarget(thread, savedLine);
    place(thread, savedLine);
    const measured = operation.demand?.read() ?? textPresentations.measure(operation.anchor.key, location);
    const aligned = measured.kind === 'ready' && Math.abs(measured.rect.top - thread.getBoundingClientRect().top - location.lineOffset) <= 1;
    if (!aligned && measured.kind === 'ready' && restorationPresentationReady(thread)
      && (wantedTop < -1 || wantedTop > thread.scrollHeight - thread.clientHeight + 1)) {
      // A lens or padding change can put the old line outside the scroll range.
      // Ready text cannot become reachable through another presentation callback.
      reader?.failTextRestoration(operation.anchor.key);
      fallBackRestoration();
      return false;
    }
    if (aligned && reader?.restorationOutcome === 'idle') releaseTextRestoration(operation);
    return aligned;
  }
  let pendingPresentationTarget: Element | null = null;
  let liveArrivalPixels = 0;
  const streamWrites = new Map<object, { following: boolean; generation: number; messageKey: string | null; streaming: boolean; before: number; top: number; motionPixels: number }>();
  const arrivingMessages = new Map<string, boolean>();
  let newestMessageSequence = 0;
  let pendingFullMessageKey: string | null = null;
  function noteMessageArrivals(): void {
    const messages = reader === null
      ? rows.filter(row => row.kind === 'agent_message').map(row => ({key:row.key, sequence:row.sequence}))
      : reader.pages.flatMap(page => page.items).filter(item => item.kind === 'row' && item.row_kind === 'agent_message').map(item => ({key:item.key, sequence:item.kind === 'row' ? item.source_sequence : 0}));
    const retained = new Set(messages.map(message => message.key));
    for (const key of arrivingMessages.keys()) if (!retained.has(key)) arrivingMessages.delete(key);
    for (const message of messages) {
      // A kept conversation catching up draws what happened while it was away as it is.
      if (message.sequence > newestMessageSequence && message.sequence > (reader?.caughtUpThroughSequence ?? 0) && !opening()) {
        if (controller.atEnd || controller.question !== null) arrivingMessages.set(message.key, true);
      }
      newestMessageSequence = Math.max(newestMessageSequence, message.sequence);
    }
    newestMessageSequence = Math.max(newestMessageSequence, reader?.coverage ?? 0);
  }
  let positionWritesPixels = 0;

  function onTextPresentation(event: Event): void {
    const { token, phase } = (event as CustomEvent<{token:object;phase:'before'|'after'}>).detail;
    const target = event.target as HTMLElement;
    // Only the live stream moves by its growth. Reading layout between historical
    // Markdown writes forces the browser to lay out the entire thread per reply.
    const height = () => target.querySelector('.markdown-block')?.getBoundingClientRect().height ?? 0;
    if (phase === 'before') {
      const messageKey = target.closest<HTMLElement>('[data-conversation-view-key]')?.dataset.conversationViewKey ?? target.closest<HTMLElement>('[data-conversation-source-key]')?.dataset.conversationSourceKey ?? null;
      const stream = target.closest<HTMLElement>('.c2-streaming');
      const streaming = stream !== null && stream.dataset.conversationStreamArrival !== 'false';
      const following = streaming ? !opening() && controller.atEnd
        : messageKey !== null && arrivingMessages.has(messageKey);
      if (streaming && following && controller.question === null && liveArrivalPixels === 0 && threadElement !== null && !conversationMotion(threadElement).active(positionMotion)) {
        // A newly admitted stream row can add a flex gap before its text writes.
        // Settle that layout now. Only the text surface growth funds the later line moves.
        if (resolveTarget(threadElement, { kind: 'newest' }) > threadElement.scrollTop) place(threadElement, { kind: 'newest' });
      }
      streamWrites.set(token, {following, generation, messageKey, streaming, before: streaming && following ? height() : 0,
        top: streaming && following ? threadElement?.scrollTop ?? 0 : 0, motionPixels:positionWritesPixels});
    } else {
      const write = streamWrites.get(token);
      streamWrites.delete(token);
      if (write?.generation === generation) {
        if (write.streaming) {
          liveArrivalPixels += streamArrivalBudget(true, write.following, write.before, write.following ? height() : 0);
          if (write.following && threadElement !== null && controller.question === null) {
            // Native anchoring can apply the text growth during the forced layout read.
            // Undo only that native shift. Preserve position writes that occurred during parsing.
            place(threadElement, { kind: 'stood', scrollTop: write.top + positionWritesPixels - write.motionPixels });
          }
        }
        else if (write.following && write.messageKey !== null) pendingFullMessageKey = write.messageKey;
      }
      requestReconciliation();
    }
  }

  function questionElement(thread: HTMLDivElement): Element | null {
    const question = controller.question;
    if (!question) return null;
    const local = threadGeometry(thread, reservedSpaceElement).sentMessage(question.messageId);
    if (local) return local;
    const wrapper = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')].find(node =>
      question.displayKey !== null && node.dataset.conversationDisplayKey === question.displayKey ||
      question.rowKey !== null && node.dataset.conversationViewKey === question.rowKey);
    return wrapper?.querySelector('.chat-u, .chat-system') ?? wrapper ?? null;
  }

  /** The view's size, its place, and how far above the newest line that was. */
  let followed = { width: 0, height: 0, top: 0, distance: 0 };
  /** Where the current line of reply travel began. */
  let lineStart = 0;
  /** Reply lines still to travel are a distance from the newest line. A view that changes size
   *  (the composer grows, the window narrows) keeps that distance, also halfway through a line.
   *  The browser can move the scroll itself on a resize, so the last place is remembered. */
  function keepDistanceFromNewest(thread: HTMLDivElement): void {
    const { clientWidth: width, clientHeight: height } = thread;
    const newest = resolveTarget(thread, { kind: 'newest' });
    if ((width !== followed.width || height !== followed.height) && placed() && controller.atEnd) {
      const top = newest - followed.distance;
      lineStart += top - followed.top;
      place(thread, { kind: 'stood', scrollTop: top });
    }
    followed = { width, height, top: thread.scrollTop, distance: newest - thread.scrollTop };
  }

  /** Apply the same target on dock, content and viewport resizes. */
  function place(thread: HTMLDivElement, target?: ThreadTarget): void {
    if (target !== undefined) {
      moveTheThread(thread, resolveTarget(thread, target));
      return;
    }
    if (!canMeasure() || !placed()) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    keepDistanceFromNewest(thread);
    if (controller.history) retireReplySpace(thread);
    takeTheReading(geometry.read(reservedSpacePixels));
    if (conversationMotion(thread).active(positionMotion)) {
      return;
    }
    const action = controller.layout(streamWrites.size > 0 || liveArrivalPixels > 0 ||
      pendingFullMessageKey !== null || arrivingMessages.size > 0);
    if (action === 'dock') keepQuestionVisible(thread);
    if (action === 'question') {
      const sent = questionElement(thread);
      if (sent) place(thread, {kind:'sent', message:sent});
    }
    if (action === 'newest') place(thread, {kind:'newest'});
  }

  /**
   * Where the thread belongs, said as what is there rather than as a pixel offset.
   * - newest: the newest line at the bottom. `clearOfTheRoom` keeps it within the content, below no answer room.
   *   While the dock opens for a send, the thread never starts below that message's start.
   * - sent: the sent message at the top, clear of the fade.
   * - kept: something now at page y `nowAt` stays at page y `wantedAt` (a pin, a saved line, the
   *   line a reader was reading when the room under them went). Resolved once, never per frame.
   * - stood: a scroll position already worked out. The stream undo and the retirement fallback
   *   put back one a browser correction (native anchoring of a stream write, a clamp) moved, and
   *   the dock's pin works out its own.
   */
  type ThreadTarget =
    | { kind: 'newest'; clearOfTheRoom?: boolean }
    | { kind: 'sent'; message: Element }
    | { kind: 'kept'; nowAt: number; wantedAt: number }
    | { kind: 'stood'; scrollTop: number };
  function resolveTarget(thread: HTMLDivElement, target: ThreadTarget): number {
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (target.kind === 'sent') return geometry.sentMessageScrollTop(target.message);
    if (target.kind === 'kept') return thread.scrollTop + target.nowAt - target.wantedAt;
    if (target.kind === 'stood') return target.scrollTop;
    const end = geometry.newestLineScrollTop(geometry.read(reservedSpacePixels).newestLineBottomPixels);
    if (target.clearOfTheRoom) return Math.max(0, Math.min(end, Math.round(geometry.baseHeight()) - thread.clientHeight));
    // A dock that has just started to open can leave the thread too short for a sent message
    // and the space under it. The thread then starts at the message, so its words show.
    const waiting = controller.question?.phase === 'pending' && dockIsOpening(thread) ? questionElement(thread) : null;
    return waiting ? Math.min(end, geometry.messageStartScrollTop(waiting)) : end;
  }


  function nobodyIsLookingAtTheTab(): boolean {
    return document.visibilityState === "hidden";
  }

  /** The dock is growing the pane. A send placed now would measure a thread that is still
   *  small, so its placement waits for DOCK_TRANSITION_END, with the thread pinned meanwhile. */
  function dockIsOpening(thread: HTMLElement): boolean {
    return thread.closest('[data-conversation-dock-state]')?.hasAttribute('data-conversation-dock-transition') === true;
  }

  /** Rest and hidden tabs keep dirty work, but never measure an invisible thread. */
  function canMeasure(): boolean {
    return !disposed && reader?.entryPhase !== "loading" && reader?.entryPhase !== "error" && !reader?.restoring && !nobodyIsLookingAtTheTab() && conversationState !== "rest";
  }

  const positionMotion = {};
  let gestureGeneration = 0;
  function cancelTravel(): void {
    gestureGeneration++;
    if (threadElement) conversationMotion(threadElement).cancel(positionMotion);
    clearArrivalTravel();
  }

  export function composed(messageId: string): void {
    cancelTravel();
    cancelTextRestoration();
    viewAnchor = null;
    retirementOwner = null;
    // In Full, replace the previous reply space and inset when we measure the
    // new question. A shorter layout here clamps scrollTop before the slide.
    if (lens === 'focus') {
      reservedSpacePixels = 0;
      retainedTopInset = null;
    }
    controller.send(messageId);
    requestReconciliation();
  }

  function clearArrivalTravel(): void {
    liveArrivalPixels = 0;
    streamWrites.clear();
    arrivingMessages.clear();
    pendingFullMessageKey = null;
  }

  function readGesture(thread: HTMLDivElement): boolean {
    if (!controller.hasGesture) return false;
    const before = controller.history;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    const end = geometry.newestLineScrollTop(geometry.read(reservedSpacePixels).newestLineBottomPixels);
    controller.scroll(thread.scrollTop, thread.scrollHeight - thread.clientHeight,
      reservedSpacePixels === 0 && actualNewestIsHeld() && Math.abs(thread.scrollTop - Math.max(0, end)) <= 1);
    if (controller.history === before) return false;
    cancelTravel();
    cancelTextRestoration();
    setThreadPlacedState('placed');
    resetEntryWait();
    pendingPresentationTarget = null;
    retirementOwner = controller.history ? {} : null;
    return true;
  }

  function beginNavigation(direction: Navigation, jump = true): void {
    // Let wheel and touch input continue between batches. A jump needs its full range.
    if (jump && initialRows !== Infinity) {
      // Measure the gesture from the end of the filled page, before the
      // browser applies the key. A prepend otherwise masks an upward step.
      initialRows = Infinity;
      flushSync();
      if (threadElement) place(threadElement);
    }
    if (threadElement) controller.startGesture(direction, threadElement.scrollTop);
  }
  // When the previous reply line was due to finish. Each line ends on the first frame
  // at or after its due time, so a line that started then would lose that wait,
  // and any late frame, on every line. A following line starts at this time instead.
  let replyLineDue = -Infinity;
  /**
   * The one animation. It goes from where the thread is now to a destination, and reads the
   * destination again on every frame, so a layout change during the move cannot leave it short.
   * `startOffset` starts it that far from where the thread is (a pinned send starts where the pin held it).
   * `current` lets a move that lost its owner stop writing; `afterFrame` runs after each write.
   */
  async function move(thread: HTMLDivElement, destination: () => number, { followsReplyLine = false, startOffset = 0, current = () => true, afterFrame }: { followsReplyLine?: boolean; startOffset?: number; current?: () => boolean; afterFrame?: () => void } = {}): Promise<boolean> {
    const remaining = thread.scrollTop + startOffset - destination();
    if (!followsReplyLine) replyLineDue = -Infinity;
    if (Math.abs(remaining) < .5) { afterFrame?.(); return true; }
    const now = performance.now();
    const duration = followsReplyLine ? REPLY_LINE_MOVE_MS : CONVERSATION_MOVE_MS;
    // Within one line's duration of the due time, this line continues the last one.
    const start = followsReplyLine && now - replyLineDue < duration ? replyLineDue : now;
    replyLineDue = followsReplyLine ? start + duration : -Infinity;
    const completed = await conversationMotion(thread).move(positionMotion, fraction => {
        if (!current()) return;
        keepDistanceFromNewest(thread);
        moveTheThread(thread, destination() + remaining * (1 - fraction));
        afterFrame?.();
      }, followsReplyLine ? REPLY_LINE_MOVE_MS : undefined, undefined, true, start);
    if (!completed) replyLineDue = -Infinity;
    return completed;
  }

  /** A question composed in the closed dock needs a stable starting coordinate
   * until the expanded height is measurable. Reopened sends never enter here. */
  function keepQuestionVisible(thread: HTMLDivElement): void {
    const question = controller.question;
    const element = questionElement(thread);
    if (!question || !element || !dockIsOpening(thread)) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    question.dockTop ??= element.getBoundingClientRect().top;
    const held = resolveTarget(thread, { kind: 'kept', nowAt: element.getBoundingClientRect().top, wantedAt: question.dockTop });
    // The pin never holds the send lower than its own place at the end of the thread, which is
    // the message's start while the thread is too short for it. So a send goes up with an opening
    // dock until it has that room, and never goes under the composer. It never comes back down.
    const wanted = Math.max(held, geometry.messageAtTheEndScrollTop(element));
    question.dockTop -= wanted - held;
    if (Math.abs(wanted - thread.scrollTop) < .5) return;
    // A thread that ends too soon gets room under the message, so it can stay where it is.
    const shortBy = wanted - (thread.scrollHeight - thread.clientHeight);
    if (shortBy > 0) {
      reservedSpacePixels += Math.ceil(shortBy);
      flushSync();
    }
    place(thread, { kind: 'stood', scrollTop: wanted });
  }

  /**
   * The sent message rises to the top. Every frame sizes the answer room for the thread's
   * height now and takes the end from the message's place now, so a thread that grows
   * during the slide (the composer shrinks, an attachment strip clears) cannot pull the
   * message down and leaves no correction for the end. A send that the dock pinned starts
   * where the pin held it, so it never moves down.
   */
  async function slideTheSent(thread: HTMLDivElement, sent: Element): Promise<boolean> {
    const top = controller.question?.dockTop;
    const startOffset = top == null ? 0 : Math.max(0, sent.getBoundingClientRect().top - top);
    return move(thread, () => {
      const message = questionElement(thread) ?? sent;
      const { room, top } = threadGeometry(thread, reservedSpaceElement).sentPlacement(message);
      // The browser clamps the scroll to the space already in the DOM.
      if (reservedSpacePixels !== room) {
        reservedSpacePixels = room;
        flushSync();
      }
      return top;
    }, { startOffset });
  }

  function moveTheThread(thread: HTMLDivElement, wanted: number): void {
    if (readGesture(thread)) {
      requestReconciliation();
      return;
    }
    const clamped = Math.max(0, Math.min(wanted, thread.scrollHeight - thread.clientHeight));
    if (Math.abs(thread.scrollTop - clamped) >= 0.5) {
      const before = thread.scrollTop;
      thread.scrollTop = clamped;
      if (!correctingRetirement) controller.wrote(thread.scrollTop);
      positionWritesPixels += thread.scrollTop - before;
      followed.distance -= thread.scrollTop - before;
      followed.top = thread.scrollTop;
      // A tab can disappear between motion frames. Remember the line actually
      // on screen without changing the motion's follow or gesture intent.
      if (canMeasure()) saveLogicalAnchor(thread);
    }
  }

  function countBelow(): void {
    const thread = threadElement;
    if (!thread) return;
    const bottom = thread.getBoundingClientRect().bottom;
    const messages = reader?.pages.flatMap(page => page.items).filter(item => item.kind === 'row' &&
      ['prompt', 'agent_message', 'prompt_refused', 'prompt_uncertain', 'prompt_discarded', 'permission_ask', 'user_input'].includes(item.row_kind) &&
      item.source_sequence > ownerReadThroughSequence) ?? [];
    const unread = new Set(messages.map(item => item.key));
    if (reader === null) {
      const messageRows = visibleRows.filter(row => ['prompt','agent_message','prompt_refused','prompt_uncertain','prompt_discarded','permission_ask','user_input'].includes(row.kind));
      const admitted = [...thread.querySelectorAll<HTMLElement>('[data-conversation-row]')].filter(node => ['prompt','agent_message','prompt_refused','prompt_uncertain','prompt_discarded','permission_ask','user_input'].includes(node.dataset.conversationRow ?? ''));
      const keys = new Set<string>();
      for (let index = 0; index < Math.min(messageRows.length, admitted.length); index++) {
        const row = messageRows[index];
        if (row.sequence > ownerReadThroughSequence && admitted[index].getBoundingClientRect().top > bottom) keys.add(row.key);
      }
      belowCount = keys.size;
      return;
    }
    belowCount = new Set([...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      .filter(node => unread.has(node.dataset.conversationViewKey!) && node.getBoundingClientRect().top > bottom)
      .map(node => node.dataset.conversationViewKey)).size;
  }
  function takeTheReading(reading: ThreadReading): void {
    countBelow();
    newestLineBottomPixels = reading.newestLineBottomPixels;
    newestLineOutOfSight = !reading.newestLineIsInSight;
    newestLineBelowTheView = reading.newestLineIsBelowTheView;
    distanceToEnd = reading.distanceToEnd;
    viewportHeight = reading.viewportHeight;
    lastRowClipped = reading.lastRowClipped;
  }

  function saveLogicalAnchor(thread:HTMLDivElement):void{
    if(reader===null||reader.restoring||latestPending&&latestIntent?.cause==='restoration-fallback'||!placed()||textRestoration?.anchor.content)return;
    const top=thread.getBoundingClientRect().top;
    const element=[...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')].find(node=>node.getBoundingClientRect().bottom>top);
    const key=element?.dataset.conversationViewKey;
    const item=reader.pages.flatMap(page=>page.items).find(item=>item.key===key);
    if(item&&element)viewAnchor={key:item.key,order:item.order,offset:element.getBoundingClientRect().top-top,following:!controller.history,content:textPresentations.capture(item.key,thread.getBoundingClientRect())};
  }

  function onThreadScroll(): void {
    const thread = threadElement;
    if (thread === null || correctingRetirement || !canMeasure() || !placed() || latestIntent?.cause === 'restoration-fallback') return;
    readGesture(thread);
    if (conversationMotion(thread).active(positionMotion)) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    keepDistanceFromNewest(thread);
    if (controller.history) retireReplySpace(thread);
    takeTheReading(geometry.read(reservedSpacePixels));
    saveLogicalAnchor(thread);
  }

  function isCurrentLatest(intent: typeof latestIntent): boolean {
    return intent !== null && latestIntent === intent && !disposed &&
      intent.generation === generation && intent.reader === reader &&
      !intent.controller?.signal.aborted && intent.gesture === gestureGeneration &&
      (intent.cause !== 'restoration-fallback' || intent.attempt === (reader?.restorationAttempt ?? 0));
  }

  async function jumpToTheNewestLine(button: HTMLButtonElement | null, cause: LatestPlacementIntent<ConversationViewReader>['cause'] = 'latest', attempt: number | null = null): Promise<void> {
    cancelTravel();
    retirementOwner = null;
    cancelTextRestoration();
    viewAnchor = null;
    resetEntryWait();
    if (cause === 'restoration-fallback') {
      // A thread still hidden stays hidden until it stands at the newest line.
      entryPresentationPending = !placementReady;
      setThreadPlacedState(placementReady ? 'placed' : 'recovering');
      pendingPresentationTarget = null;
      reservedSpacePixels = 0;
    } else {
      setThreadPlacedState('placed');
      entryPresentationPending = false;
    }
    const intent: LatestPlacementIntent<ConversationViewReader> = {
      reader, generation, cause, attempt, gesture: gestureGeneration,
      controller: new AbortController(),
      admitted: reader === null,
      focusButton: button
    };
    controller.jump(intent);
    if (intent.reader !== null) {
      const admitted = cause === 'restoration-fallback' && intent.controller !== null
        ? await intent.reader.loadLatest({kind:'restoration-fallback', signal:intent.controller.signal, isCurrent:() => isCurrentLatest(intent)})
        : await intent.reader.load({kind:"timeline",key:null},null,"older",true, {kind:'restoration-fallback',signal:intent.controller!.signal,isCurrent:() => isCurrentLatest(intent)});
      if (!isCurrentLatest(intent)) return;
      if (!admitted) {
        controller.open(cause === 'latest');
        if (cause === 'restoration-fallback' && !placementReady) {
          // The newest page did not come. A hidden thread opens at the end of what it holds.
          setThreadPlacedState('unplaced');
        } else if (cause === 'restoration-fallback') {
          entryPresentationPending = false;
        }
        requestReconciliation();
        return;
      }
      intent.admitted = true;
    }
    if (!isCurrentLatest(intent)) return;
    requestReconciliation();
  }

  function onFocusIn(event: FocusEvent): void {
    const intent = latestIntent;
    if (intent !== null && event.target !== intent.focusButton && event.target !== document.body) {
      intent.focusButton = null;
    }
  }

  function restoredAnchorElement(thread: HTMLDivElement): HTMLElement | null {
    if (viewAnchor === null || viewAnchor.following) return null;
    const nodes = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')];
    const exact = nodes.find(node => node.dataset.conversationViewKey === viewAnchor?.key);
    if (exact) return exact;
    if (viewAnchor.content) return null;
    const items = reader?.pages.flatMap(page => page.items) ?? [];
    const candidates = nodes.map(node => ({node,item:items.find(item => item.key === node.dataset.conversationViewKey)}))
      .filter(candidate => candidate.item !== undefined)
      .sort((a,b) => a.item!.order.sequence-b.item!.order.sequence || a.item!.order.slot-b.item!.order.slot);
    const next = candidates.find(candidate => candidate.item!.order.sequence >= viewAnchor!.order.sequence);
    return next?.node ?? candidates.at(-1)?.node ?? null;
  }

  /** Readiness belongs to a projected wrapper or a direct row-backed presentation root. */
  function presentationRoots(thread: HTMLDivElement): HTMLElement[] {
    const roots = reader !== null
      ? [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      : [...(contentElement?.querySelector<HTMLElement>(':scope > [data-conversation-transcript]')?.children ?? [])]
        .filter((node): node is HTMLElement => node instanceof HTMLElement);
    return roots.filter(node => node.getBoundingClientRect().height > 0);
  }

  /** Released previews keep their height but do not load until they approach the reader. */
  function restorationPresentationReady(thread: HTMLDivElement): boolean {
    if (contentElement === null) return false;
    const viewport = thread.getBoundingClientRect();
    for (const released of contentElement.querySelectorAll<HTMLElement>('[data-visible-content-state="released"]')) {
      const bounds = released.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) return false;
    }
    return presentationReady(contentElement);
  }

  /** An open waits for its visible tail, but never beyond ENTRY_PRESENTATION_WAIT_MS. */
  let entryWaitDeadline: number | null = null;
  let entryWaitTimer: ReturnType<typeof setTimeout> | null = null;
  const entryDemands = new Map<HTMLElement, () => void>();
  function resetEntryWait(): void {
    if (entryWaitTimer !== null) clearTimeout(entryWaitTimer);
    entryWaitTimer = null;
    entryWaitDeadline = null;
    for (const release of entryDemands.values()) release();
    entryDemands.clear();
  }
  function entryWaitExpired(): boolean {
    const now = performance.now();
    if (entryWaitDeadline === null) {
      entryWaitDeadline = now + ENTRY_PRESENTATION_WAIT_MS;
      entryWaitTimer = setTimeout(() => { entryWaitTimer = null; requestReconciliation(); }, ENTRY_PRESENTATION_WAIT_MS);
    }
    return now >= entryWaitDeadline;
  }

  // The tail must fill the final viewport before it can appear. Once the dock has
  // opened, mount the rest of the same page in small batches. Keep native selection,
  // find and scroll: no estimated heights or recycling of rows during a gesture.
  let initialRows = $state(Infinity);
  $effect(() => {
    const thread = threadElement;
    if (!thread || reader?.entryPhase !== 'complete' || !placementReady ||
        conversationState === 'rest' || initialRows === Infinity) return;
    let yieldedToInput = false;
    const extend = () => {
      // Read the native wheel delta before a prepend changes scrollTop. If the
      // browser has not applied it yet, give it a frame to do so.
      if (controller.hasGesture) readGesture(thread);
      if (!controller.history && (dockIsOpening(thread) || (controller.hasGesture && !yieldedToInput))) {
        yieldedToInput = controller.hasGesture;
        frame = requestAnimationFrame(extend);
        return;
      }
      initialRows = thread.querySelector('[data-more-initial-rows]')
        ? initialRows + TRANSCRIPT_ROWS_PER_FRAME : Infinity;
    };
    let frame = requestAnimationFrame(extend);
    return () => cancelAnimationFrame(frame);
  });
  /** Every row from the top of the view to the end has finished presenting, so nothing in
   * the tail can grow once the thread is shown. A held body in view is asked for now, so it
   * parses or loads while the thread is still hidden instead of after its first frame. */
  function visibleTailReady(thread: HTMLDivElement): boolean {
    const box = thread.getBoundingClientRect();
    // While the dock opens, the thread grows on toward the height it lands at, at most the
    // screen. The tail is what it will show then, so nothing in it loads after the reveal.
    const viewport = dockIsOpening(thread) ? { top: Math.min(box.top, box.bottom - window.innerHeight), bottom: box.bottom } : box;
    const roots = reader !== null
      ? [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      : [...(contentElement?.querySelector<HTMLElement>(':scope > [data-conversation-transcript]')?.children ?? [])]
        .filter((node): node is HTMLElement => node instanceof HTMLElement);
    // A Full page can end in slots without a visual row, such as token usage.
    if (initialRows !== Infinity && contentElement?.querySelector('[data-more-initial-rows]') &&
        (roots.length === 0 || contentElement.getBoundingClientRect().height < window.innerHeight)) {
      initialRows *= 2;
      requestReconciliation();
      return false;
    }
    // A message row always draws. Held messages with no drawn row are not rendered yet.
    if (reader !== null && roots.length === 0 && reader.pages.some(page => page.items.some(isMessageRow))) return false;
    let ready = true;
    for (const root of roots) {
      // A row of no height at the end (live output before its first text) is still in the tail.
      if (root.getBoundingClientRect().bottom < viewport.top) continue;
      if (!presentationReady(root) || [root, ...root.querySelectorAll<HTMLElement>('[data-visible-content-restoring]')]
        .some(node => node.hasAttribute('data-visible-content-restoring') && node.closest('[data-visible-content-state="released"], [data-visible-content-state="retained"]') === null)) ready = false;
    }
    for (const held of contentElement?.querySelectorAll<HTMLElement>('[data-visible-content-state="released"]') ?? []) {
      const bounds = held.getBoundingClientRect();
      if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom || entryDemands.has(held)) continue;
      entryDemands.set(held, demandVisibleContent(held, () => held));
      ready = false;
    }
    return ready;
  }

  /** The scroller reaches past the column by its scrollbar's width. Measured before every
   * placement, so the line wraps an open is placed with are the ones it is shown with. */
  function measureScrollbarGutter(thread: HTMLDivElement): void {
    const gutter = `${Math.max(0, thread.offsetWidth - thread.clientWidth)}px`;
    if (thread.style.getPropertyValue("--cv-scrollbar-gutter") !== gutter) thread.style.setProperty("--cv-scrollbar-gutter", gutter);
  }

  function landTheOpen(thread: HTMLDivElement): void {
    if (controller.history && textRestoration?.anchor.content && alignSavedText(thread)) return;
    if (controller.history && viewAnchor !== null){
      const element=restoredAnchorElement(thread);
      if(element){place(thread,{kind:'kept',nowAt:element.getBoundingClientRect().top,wantedAt:thread.getBoundingClientRect().top+viewAnchor.offset});return;}
    }
    place(thread, { kind: 'newest' });
  }

  /** All causes retain their intent until one pass settles the latest DOM. */
  function requestReconciliation(): void {
    dirty = true;
    if (queued || !canMeasure()) return;
    queued = true;
    const startedIn = generation;
    void reconcileTheThread(startedIn);
  }

  async function reconcileTheThread(startedIn: number): Promise<void> {
    try {
      while (dirty && startedIn === generation && canMeasure()) {
        // Keep this pass associated with the click that requested it, including
        // both layout waits and the later focus handoff.
        const intent = latestIntent;
        const gesture = gestureGeneration;
        let followingMore = false;
        let provisionalNewest = false;
        // A tall send let go: its answer starts below the view, so the thread moves there once.
        let answerBelowTheView = false;
        // Svelte and managed Markdown finish their DOM writes before the reading.
        await tick();
        if (startedIn !== generation || gesture !== gestureGeneration || !canMeasure()) return;
        if (intent !== latestIntent) {
          dirty = true;
          continue;
        }
        const thread = threadElement;
        if (thread === null || !threadGeometry(thread, reservedSpaceElement).hasShape()) {
          // The first nonzero observation resumes this work without a microtask loop.
          dirty = false;
          return;
        }
        dirty = false;
        measureScrollbarGutter(thread);
        keepDistanceFromNewest(thread);

        let geometry = threadGeometry(thread, reservedSpaceElement);
        tailGap = geometry.gap();
        takeTheReading(geometry.read(reservedSpacePixels));

        for (const key of arrivingMessages.keys()) {
          const message = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')].find(node => node.dataset.conversationViewKey === key || node.dataset.conversationSourceKey === key);
          if (message === undefined) arrivingMessages.delete(key);
          else if (presentationReady(message)) pendingFullMessageKey = key;
        }
        const question = controller.question;
        const asking = questionElement(thread);
        const waitingForTheDock = question?.phase === 'pending' && dockIsOpening(thread);
        if (question && !waitingForTheDock) {
          if (asking && presentationReady(asking)) {
            const wrapper = asking.closest<HTMLElement>('[data-conversation-view-key]');
            question.displayKey = wrapper?.dataset.conversationDisplayKey ?? null;
            question.rowKey = wrapper?.dataset.conversationViewKey ?? null;
            const room = geometry.answerRoomPixels(asking);
            const after = geometry.rowAfter(asking);
            controller.measureQuestion(lens === 'focus', asking.getBoundingClientRect().height,
              thread.clientHeight, room, after === null ? 'none' : presentationReady(after) ? 'ready' : 'presenting');
            reservedSpacePixels = controller.question ? room : 0;
            if (controller.question) {
              retainedTopInset = SENT_MESSAGE_TOP_GAP_PIXELS;
              clearArrivalTravel();
            } else {
              answerBelowTheView = question.phase === 'held' && !question.roomed;
            }
          } else if (!asking && !outgoingMessages.some(message => message.messageId === question.messageId)) {
            controller.open(false);
            reservedSpacePixels = 0;
            retainedTopInset = null;
          }
        }

        if (controller.history) retireReplySpace(thread);
        // Space is part of layout. Place only after its final DOM height is present.
        await tick();
        if (startedIn !== generation || gesture !== gestureGeneration || !canMeasure() || thread !== threadElement) return;
        if (intent !== latestIntent) {
          dirty = true;
          continue;
        }
        geometry = threadGeometry(thread, reservedSpaceElement);
        if (!geometry.hasShape()) return;
        takeTheReading(geometry.read(reservedSpacePixels));

        // Recovery owns an explicit newest destination. It never uses opening's
        // old row offset, even while newest content is pending.
        if (intent?.cause === 'restoration-fallback' && isCurrentLatest(intent) && !intent.admitted) return;
        if (opening() || !controller.history && reader?.entryPhase === 'placing') {
          if (reader !== null && reader.pages.length === 0 && (reader.status === null || reader.loading)) return;
          const targetKey = controller.history ? viewAnchor?.key ?? null : null;
          if (targetKey !== null) {
            const held = restoredAnchorElement(thread);
            if (held) {
              // This provisional hidden position gives lazy content near the held
              // line a chance to hydrate before the final placement is revealed.
              landTheOpen(thread);
            }
            if (textRestoration?.anchor.content) {
              if (!alignSavedText(thread)) return;
            } else if (!restorationPresentationReady(thread)) return;
          }
          if (targetKey === null) landTheOpen(thread);
          const destination = presentationRoots(thread).at(-1) ?? contentElement ?? thread;
          const target = (targetKey === null ? destination : restoredAnchorElement(thread) ?? undefined);
          if (target === undefined) return;
          const restoringAnchor = targetKey !== null;
          if (!restoringAnchor && !visibleTailReady(thread)) {
            // The tail is still presenting. Stay hidden until it is done. Only a body that
            // outlasts the wait is shown at the provisional newest position, which is
            // already applied, and placed again once it presents.
            if (!entryWaitExpired()) return;
            provisionalNewest = true;
            pendingPresentationTarget = target;
          } else pendingPresentationTarget = null;
          // Position while hidden, then let active lazy blocks finish their own presentation.
          await tick();
          if (startedIn !== generation || gesture !== gestureGeneration || !canMeasure() || thread !== threadElement) return;
          if (!provisionalNewest && !restoringAnchor) {
            // The tail is read where the open lands. Its rows can have changed during the tick.
            landTheOpen(thread);
            if (!visibleTailReady(thread)) { entryWaitExpired(); return; }
          }
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
        }

        const movement = controller.movement({
          focus: lens === 'focus',
          reply: answerBelowTheView || pendingFullMessageKey !== null,
          awaitingBody: arrivingMessages.size > 0,
          distance: distanceToEnd,
          arrival: liveArrivalPixels
        });
        if (reader?.entryPhase === 'placing') {
          // Reader input can end automatic entry before presentation settles.
          if (!controller.history) landTheOpen(thread);
          reader.finishEntry();
        } else if (opening()) {
          landTheOpen(thread);
        } else if (waitingForTheDock) {
          // The send is placed when the dock ends. Until then the pin keeps it where it showed,
          // and removing the old room must not move it.
          place(thread);
        } else if ((movement === 'recover' || movement === 'jump') && isCurrentLatest(intent) && intent?.admitted) {
          retirementOwner = intent;
          // The newest line, within the content: the room under an earlier send drains as the
          // thread arrives. The destination is read every frame, so the top inset that the
          // drain gives back moves it with the content.
          const latest: ThreadTarget = { kind: 'newest', clearOfTheRoom: true };
          let completed = true;
          if (movement === 'recover') {
            // A failed restoration is not a journey the reader asked for: it lands at once.
            place(thread, latest);
            retireReplySpace(thread, true, true);
          } else completed = await move(thread, () => resolveTarget(thread, latest), {
            current: () => isCurrentLatest(intent) && retirementOwner === intent,
            afterFrame: () => retireReplySpace(thread, true, true),
          });
          if (!completed || !isCurrentLatest(intent) || thread !== threadElement) return;
          // Each frame drained only range that its intended position no longer needs.
          // The arrival position fits the real bottom without an intermediate clamp.
          await tick();
          if (!isCurrentLatest(intent) || thread !== threadElement) return;
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
          if (movement === 'recover') {
            await tick();
            if (!isCurrentLatest(intent) || thread !== threadElement || !canMeasure()) return;
            // Reveal readable newest content without reviving the saved text
            // demand. Retain recovery until the final row finishes presentation.
            // Existing layout notifications resume placement after body release.
            geometry = threadGeometry(thread, reservedSpaceElement);
            takeTheReading(geometry.read(reservedSpacePixels));
            if (!isCurrentLatest(intent)) return;
            place(thread, { kind: 'newest' });
          }
        } else if (movement === 'sliding' && controller.question) {
          const sent = questionElement(thread);
          if (!sent || !presentationReady(sent)) return;
          const current = controller.question;
          const completed = await slideTheSent(thread, sent);
          if (!completed || startedIn !== generation || gesture !== gestureGeneration || controller.question !== current) return;
          controller.settled(current);
          dirty = true;
        } else if (movement === 'held') {
          place(thread);
        } else if (movement === 'reply' || movement === 'newest') {
          if (pendingFullMessageKey !== null) {
            const key = pendingFullMessageKey;
            const message = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')]
              .find(node => node.dataset.conversationViewKey === key || node.dataset.conversationSourceKey === key);
            if (message && !presentationReady(message)) return;
          }
          clearArrivalTravel();
          if (movement === 'reply') await move(thread, () => resolveTarget(thread, {kind:'newest'}));
          else place(thread, {kind:'newest'});
        } else if (movement === 'wait') {
          return;
        } else if (movement === 'line') {
          const distance = distanceToEnd;
          const last = contentElement?.lastElementChild;
          const line = last ? Number.parseFloat(getComputedStyle(last).lineHeight) : 24;
          const step = Math.min(distance, Number.isFinite(line) && line > 0 ? line : 24);
          lineStart = thread.scrollTop;
          // One line toward the newest line, never past it.
          await move(thread, () => Math.min(resolveTarget(thread, { kind: 'newest' }), lineStart + step), { followsReplyLine: true });
          if (startedIn !== generation || gesture !== gestureGeneration) return;
          const moved = Math.max(0, thread.scrollTop - lineStart);
          liveArrivalPixels = moved < 0.5 ? 0 : Math.max(0, liveArrivalPixels - moved);
          const remaining = threadGeometry(thread, reservedSpaceElement).read(reservedSpacePixels).newestLineBottomPixels;
          if (streamTravelFits(geometry.newestLineScrollTop(remaining) - thread.scrollTop, liveArrivalPixels)) {
            dirty = true;
            followingMore = true;
          } else liveArrivalPixels = 0;
        }
        if (startedIn !== generation || gesture !== gestureGeneration || thread !== threadElement) return;
        if (!provisionalNewest && reader?.restorationOutcome === 'pending') {
          // Settle the attempt before its final exact-address proof. Keep the
          // transcript hidden until the original address fits final geometry.
          const entryReader = reader;
          const operation = textRestoration;
          reader.settleTextRestoration();
          await tick();
          if (startedIn !== generation || gesture !== gestureGeneration || thread !== threadElement || reader !== entryReader || operation !== textRestoration || intent !== latestIntent) return;
          let finalReady: boolean;
          if (operation?.anchor.content) finalReady = alignSavedText(thread);
          else {
            landTheOpen(thread);
            finalReady = restorationPresentationReady(thread);
          }
          if (!finalReady) {
            const anchor = entryReader.restorationAnchor;
            if (anchor && entryReader.restorationOutcome === 'idle') entryReader.failTextRestoration(anchor.key);
            releaseTextRestoration(operation);
            fallBackRestoration();
            return;
          }
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
        }
        if (textRestoration?.anchor.content && opening() && !alignSavedText(thread)) {
          if (reader?.restorationOutcome === 'idle') reader.failTextRestoration(textRestoration.anchor.key);
          releaseTextRestoration(textRestoration);
          fallBackRestoration();
          return;
        }
        // A hidden failed restoration is shown at the newest line once its tail has presented.
        if (!placementReady && intent?.cause === 'restoration-fallback' && isCurrentLatest(intent)
          && !visibleTailReady(thread) && !entryWaitExpired()) return;
        setThreadPlacedState(provisionalNewest ? 'provisional' : 'placed');
        entryPresentationPending = provisionalNewest || pendingPresentationTarget !== null && thread.contains(pendingPresentationTarget) && !presentationReady(pendingPresentationTarget);
        if (!entryPresentationPending) pendingPresentationTarget = null;
        if (!provisionalNewest) {
          reader?.settleTextRestoration();
          releaseTextRestoration(textRestoration);
          stopRestorationWait();
          resetEntryWait();
        }
        if (controller.question?.phase === 'sliding') dirty = true;
        takeTheReading(geometry.read(reservedSpacePixels));
        newestLineOutOfSight = !geometry.newestLineIsInSight(newestLineBottomPixels) && !followingMore;
        newestLineBelowTheView = geometry.newestLineIsBelowTheView(newestLineBottomPixels) && !followingMore;
        const finalRow = presentationRoots(thread).at(-1) ?? contentElement ?? thread;
        const latestPresented = intent?.cause !== 'restoration-fallback' || presentationReady(finalRow);
        const latestPlaced = latestPending && isCurrentLatest(intent) && intent?.admitted && actualNewestIsHeld()
          && reservedSpacePixels === 0 && Math.abs(thread.scrollTop - Math.max(0, geometry.newestLineScrollTop(newestLineBottomPixels))) <= 1
          && !newestLineOutOfSight && latestPresented;
        if (latestPlaced) { controller.open(false); retirementOwner = null; }
        else if (controller.atEnd && !followingMore && !provisionalNewest && lastRowClipped) {
          place(thread, {kind:'newest'});
        }
        saveLogicalAnchor(thread);
        if (latestPlaced && intent !== null) {
          // Wait for Latest to leave the DOM before returning the keyboard to the thread.
          await tick();
          if (startedIn !== generation || gesture !== gestureGeneration || !controller.atEnd || thread !== threadElement) return;
          const focusButton = intent.focusButton;
          if (focusButton !== null &&
              (document.activeElement === focusButton || document.activeElement === document.body)) {
            thread.focus({ preventScroll: true });
          }
        }
      }
    } finally {
      queued = false;
      if (dirty && canMeasure()) requestReconciliation();
    }
  }

  $effect.pre(() => {
    const wanted = conversationId;
    const wantedReader = reader;
    untrack(() => {
      if (conversationOnScreen === wanted && readerOnScreen === wantedReader) return;
      cancelTravel();
      generation += 1;
      stopRestorationWait();
      releaseTextRestoration(textRestoration);
      const anchor = wantedReader?.restorationAnchor ?? viewAnchor;
      textRestoration = anchor && !anchor.following ? {reader:wantedReader, anchor:copyViewReaderAnchor(anchor), attempt:wantedReader?.restorationAttempt ?? 0, demand:null, unsubscribe:null} : null;
      controller.changeReader(readerOnScreen, wantedReader, outgoingMessages, !!textRestoration);
      initialRows = wantedReader?.transcript && !wantedReader.restoring && !textRestoration ? INITIAL_TRANSCRIPT_ROWS : Infinity;
      readerOnScreen = wantedReader;
      setThreadPlacedState('unplaced');
      entryPresentationPending = true;
      pendingPresentationTarget = null;
      resetEntryWait();
      newestMessageSequence = 0;
      noteMessageArrivals();
      retirementOwner = null;
      retainedTopInset = null;
      reservedSpacePixels = 0;
      conversationOnScreen = wanted;
      syncRestorationWait();
      requestReconciliation();
    });
  });

  // The browser can miss a prepend during a wheel gesture, or anchor a
  // different row when a split turn gains its ending. Keep the row in view.
  async function keepTopRow(thread: HTMLDivElement): Promise<void> {
    const top = thread.getBoundingClientRect().top;
    const row = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      .find(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.height > 0 && bounds.bottom > top;
      });
    if (!row) return;
    const start = thread.scrollTop;
    const before = row.getBoundingClientRect().top - top;
    const startedIn = generation;
    await tick();
    if (startedIn !== generation || !thread.contains(row) ||
        !controller.history || !placed() || !canMeasure()) return;
    const now = row.getBoundingClientRect().top - thread.getBoundingClientRect().top;
    // Keep upward wheel input. Correct only the drift left after native anchoring.
    const wantedAt = before + Math.max(0, start - thread.scrollTop);
    if (now > wantedAt) place(thread, { kind: 'kept', nowAt: now, wantedAt });
  }

  /** Read the thread as it is now, before this update is written into it. */
  $effect.pre(() => {
    rows;
    reader?.revision;
    initialRows;
    reader?.entryPhase;
    reader?.restoring;
    reader?.restorationOutcome;
    const attempt = reader?.restorationAttempt ?? 0;
    untrack(() => {
      if (textRestoration && textRestoration.attempt !== attempt) {
        generation += 1;
        releaseTextRestoration(textRestoration);
        const anchor = reader?.restorationAnchor ?? textRestoration.anchor;
        textRestoration = {...textRestoration, anchor:copyViewReaderAnchor(anchor), attempt, demand:null, unsubscribe:null};
        viewAnchor = copyViewReaderAnchor(anchor);
        setThreadPlacedState('unplaced');
      }
      if (reader?.restorationOutcome === 'failed' || reader?.restorationOutcome === 'unavailable') fallBackRestoration();
      syncRestorationWait();
    });
    visibleRows;
    ownerReadThroughSequence;
    lens;
    outgoingMessages;
    threadElement;
    untrack(() => {
      if (reader && controller.history && placed() && canMeasure() && threadElement)
        void keepTopRow(threadElement);
      noteMessageArrivals();
      requestReconciliation();
    });
  });

  $effect.pre(() => {
    const wanted = conversationState;
    untrack(() => {
      const previous = stateOnScreen;
      const moved = stateHasBeenDrawn && previous !== wanted;
      stateHasBeenDrawn = true;
      stateOnScreen = wanted;
      syncRestorationWait();
      if (!moved) return;
      // Changing height is not a reason to move the thread. Only coming back from
      // rest is, because the thread was not there to be read a moment ago.
      if (wanted === "rest") {
        // A restored reader stays idle. Its anchor already has a full page.
        if (reader?.entryPhase === 'complete') initialRows = INITIAL_TRANSCRIPT_ROWS;
        cancelTravel();
        controller.open(false);
      }
      if (previous === "rest" && wanted !== "rest") {
        // Opening from the dock is an explicit open, and every explicit open lands at the
        // newest line. A place the reader scrolled up to before docking is dropped.
        if (textRestoration !== null) cancelTextRestoration();
        if (viewAnchor !== null && !viewAnchor.following) viewAnchor = null;
        cancelTravel();
        controller.openDock();
        retirementOwner = null;
        reservedSpacePixels = 0;
        retainedTopInset = null;
        // The thread was not drawn at rest, so it is shown only once it is placed.
        setThreadPlacedState('unplaced');
        entryPresentationPending = true;
        resetEntryWait();
        // Reading far back can have let go of the newest page. Fetch it while still hidden.
        if (reader !== null && reader.transcript && reader.pages.length > 0 && !actualNewestIsHeld())
          void jumpToTheNewestLine(null, 'restoration-fallback', reader.restorationAttempt);
      }
      requestReconciliation();
    });
  });

  $effect(() => {
    const thread = threadElement;
    const content = contentElement;
    if (thread === null || content === null) return;
    thread.addEventListener('conversation-text-presentation', onTextPresentation);
    // The dock marks its host only after its first measure, which can come after this thread
    // mounts. The event bubbles, so the thread hears the host that holds it, whenever it was marked.
    const onDockTransitionEnd = (event: Event): void => {
      if (!(event.target instanceof Node) || !event.target.contains(thread)) return;
      requestReconciliation();
    };
    window.addEventListener(DOCK_TRANSITION_END, onDockTransitionEnd);
    const onFind = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') initialRows = Infinity;
    };
    window.addEventListener('keydown', onFind);
    const stopFollowing = conversationMotion(thread).following(keys => {
      if (!canMeasure()) return;
      if (keys.includes(positionMotion)) return;
      // Size writes run first in the shared frame, so the thread is placed on this frame's layout.
      place(thread);
    });
    const observer = new ResizeObserver(() => {
      // The composer can resize between the slide's frame and paint.
      if (!canMeasure()) { dirty = true; return; }
      place(thread);
      requestReconciliation();
    });
    const acceptanceObserver = new MutationObserver(() => {
      place(thread);
      requestReconciliation();
    });
    acceptanceObserver.observe(content, {subtree:true, childList:true, attributes:true, attributeFilter:["data-conversation-accepted", "data-conversation-sending", "aria-busy", "data-markdown-rendering", "data-visible-content-state", "data-visible-content-restoring"]});
    observer.observe(thread);
    observer.observe(content);
    return () => { window.removeEventListener('keydown', onFind); thread.removeEventListener('conversation-text-presentation', onTextPresentation); window.removeEventListener(DOCK_TRANSITION_END, onDockTransitionEnd); observer.disconnect(); acceptanceObserver.disconnect(); stopFollowing(); conversationMotion(thread).cancel(positionMotion); };
  });

  onMount(() => {
    const onVisible = (): void => {
      syncRestorationWait();
      if (document.visibilityState === "visible" && dirty) requestReconciliation();
    };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      disposed = true;
      resetEntryWait();
      controller.open(false);
      stopRestorationWait();
      releaseTextRestoration(textRestoration);
      generation += 1;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusin", onFocusIn);
    };
  });

  $effect(() => {
    if (lens !== "focus" || !contentElement || !placementReady || conversationState === "rest") return;
    const thread = threadElement;
    if (thread && controller.atEnd) return watchFocusMotion(contentElement,
      (before, after) => controller.allowFocusMotion(before, after, dockIsOpening(thread)));
  });

  // One column. The scroller keeps a stable gutter for its scrollbar, which would pull every
  // line of the transcript in from the column's right edge by the scrollbar's width while the
  // header, the asks and the composer reach it. The scroller instead reaches past the column
  // by exactly that width, measured, so its content box is the column itself and the scrollbar
  // stands just outside it.
  $effect(() => {
    const thread = threadElement;
    if (thread === null) return;
    const measure = (): void => measureScrollbarGutter(thread);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(thread);
    return () => observer.disconnect();
  });

  const jumpShown = $derived(controller.showLatest(newerHistory || newerThanUnplacedAnchor,
    distanceToEnd, viewportHeight, lastRowClipped));
  $effect(() => {
    jump = jumpShown
      ? { label: belowCount > 0 ? `${belowCount} new ${belowCount === 1 ? "message" : "messages"}` : "Jump to latest",
          go: (button) => void jumpToTheNewestLine(button) }
      : null;
  });
</script>

<div class="chat-thread-shell">
  <!-- A reachable reading region, so the keyboard can scroll it. -->
  <!-- The keyboard region keeps native scrolling and only cancels automatic travel. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="chat-thread"
    style:padding-top={retainedTopInset !== null ? `${retainedTopInset}px` : undefined}
    data-conversation-thread
    data-initial-rows={initialRows !== Infinity || undefined}
    data-focus-thread={lens === "focus" ? "" : undefined}
    data-conversation-placement-ready={placementReady}
    data-conversation-position-owner={latestPending ? "latest" : controller.history ? "manual" : controller.question !== null ? "sent" : "following"}
    role="region"
    aria-label="Conversation"
    tabindex="0"
    bind:this={threadElement}
    onloadcapture={requestReconciliation}
    onscroll={(event) => { atTheTop = event.currentTarget.scrollTop <= 0.5; onThreadScroll(); }}
    onscrollend={() => controller.scrollEnd()}
    onwheel={(event) => { if (event.deltaY) beginNavigation(event.deltaY < 0 ? 'up' : 'down', false); }}
    ontouchmove={() => beginNavigation('either', false)}
    onpointermove={(event) => {
      const thread = event.currentTarget;
      if (initialRows !== Infinity && event.target === thread && event.offsetX >= thread.clientWidth) initialRows = Infinity;
    }}
    onpointerdown={(event) => { if (event.target === event.currentTarget) beginNavigation('either'); }}
    onkeydown={(event) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) beginNavigation('up');
      else if (["ArrowDown", "PageDown", "End"].includes(event.key)) beginNavigation('down');
      else if (event.key === " ") beginNavigation(event.shiftKey ? 'up' : 'down');
    }}
    data-at-top={atTheTop ? "true" : "false"}
    data-more-below={newestLineBelowTheView || newerHistory ? "true" : "false"}
  >
    <div class="chat-thread-content" data-conversation-content bind:this={contentElement}>
    {#if emptyState && rows.length === 0 && outgoingMessages.length === 0}
      {@render emptyState()}
    {/if}
    {#if reader!==null}
      <ProjectedTranscript {initialRows} {controller} {activityUncertain} {destinationName} {reader} {models} {ownSenderLabel} {outgoingMessages} {withdrawnDisplayIds} {onStopDrawingMessage} {onSendAgain}/>
    {:else}
    <ConversationTranscript
      {controller}
      {withdrawnDisplayIds}
      {rows}
      {visibleRows}
      {lens}
      {models}
      {ownSenderLabel}
      {activityUncertain}
      {destinationName}
      {conversationId}
      {outgoingMessages}
      {onStopDrawingMessage}
      {onSendAgain}
    />
    {/if}
    </div>
    {#if reservedSpacePixels > 0}
      <div
        class="c2-reserved"
        data-conversation-reserved-space
        bind:this={reservedSpaceElement}
        style:height={`${reservedSpacePixels}px`}
        style:margin-top={`${-tailGap}px`}
        aria-hidden="true"
      ></div>
    {/if}
  </div>
</div>

<style>
  /* The thread's edges. The header above is a solid canvas: while anything is scrolled up under
     it, the thread fades in over 40px from the header's bottom edge, so a line or a card edge
     passing under it is drawn out softly, never sliced and never ruled off. At the top there is
     nothing beyond the edge and it stands sharp. At the bottom, only while newer content is
     below the view, the last 16px above the composer dissolve. The thread reaches over its
     scrollbar's gutter so the column's text stays put (the gutter is measured into
     --cv-scrollbar-gutter). It also reaches 8px past each side of the column and pads the same
     back, because a row's hover fill stands that far outside the column and the thread cuts
     what is outside itself. */
  .chat-thread {
    margin-inline: calc(-1 * var(--cv-s2)) calc(-1 * (var(--cv-s2) + var(--cv-scrollbar-gutter, 0px)));
    padding-inline: var(--cv-s2);
  }
  /* The gutter keeps its final width throughout. Reveal a thumb only at its real size. */
  @media (hover: hover) and (pointer: fine) and (forced-colors: none) {
    .chat-thread[data-initial-rows] { scrollbar-color: transparent transparent; }
  }
  /* Fade just the edges over the canvas. A full-thread mask recomposites the
     whole transcript on every frame of a 12px spinner. */
  .chat-thread-shell::before, .chat-thread-shell::after {
    position: absolute;
    inset-inline: calc(-1 * var(--cv-s2));
    z-index: 1;
    pointer-events: none;
  }
  .chat-thread-shell:has(> .chat-thread[data-at-top="false"])::before {
    content: "";
    top: 0;
    /* An opening dock has no fade at 60px and the whole fade at 160px. */
    height: clamp(0px, 40% - 24px, 40px);
    background: linear-gradient(to bottom, var(--cv-canvas), color-mix(in srgb, var(--cv-canvas) 65%, transparent) 40%, transparent);
  }
  .chat-thread-shell:has(> .chat-thread[data-more-below="true"])::after {
    content: "";
    bottom: 0;
    height: 16px;
    background: linear-gradient(to top, var(--cv-canvas), transparent);
  }
  /* An empty conversation takes the whole view, so its one line stands in the middle. */
  .chat-thread-content:has(> :global([data-conversation-empty])) { flex: 1 0 auto; justify-content: center; }
  /* Answer room is not content and never shrinks to make room for content. Keep it out of the
     browser's choice of scroll anchor. */
  .c2-reserved { flex: none; overflow-anchor: none; }
</style>
