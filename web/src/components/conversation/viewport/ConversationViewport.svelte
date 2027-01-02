<script lang="ts">
  /** Preserve the visible row when the browser does not anchor a prepend.
   * Entry and accepted sends retain their destination until presentation is ready.
   * Layout preserves the newest line or a held target without travel. Only actual
   * arriving stream text funds line travel, so a relayout cannot replay a backlog.
   */
  import type { CloudStatusLine } from "../../../lib/cloud/words";
  import { flushSync, onMount, tick, untrack, setContext, type Snippet } from "svelte";
  import type { ConversationJump } from "./viewportConfiguration";
  import ProjectedTranscript from '../view/ProjectedTranscript.svelte';
  import {ConversationViewReader,type ViewReaderAnchor} from '../../../lib/conversation/view/reader.svelte';
  import { conversationMotion, CONVERSATION_MOVE_MS } from "../../../lib/conversation/surfaceMotion";
  import { DOCK_TRANSITION_END } from "../../../lib/conversation/layout/dock";
  import type { ConversationState } from "../../../lib/conversation/conversationState";
  import type { ConversationLens } from "../../../lib/conversation/lens";
  import type { SentMessage } from "../../../lib/conversation/sentMessages/fate";
  import type { TranscriptRow } from "../../../lib/conversation/transcript";
  import type {
    BackendModel,
  } from "../../../lib/conversation/wire";
  import { INITIAL_TRANSCRIPT_ROWS, TRANSCRIPT_ROWS_PER_FRAME, ENTRY_PRESENTATION_WAIT_MS, FIELD_GAP_PIXELS, REPLY_LINE_MOVE_MS, SENT_MESSAGE_TOP_GAP_PIXELS, TEXT_RESTORATION_WAIT_MS } from "./viewportConfiguration";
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
    cloudLine = null,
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
    cloudLine?: CloudStatusLine | null;
    destinationName?: string;
    conversationState: ConversationState | null;
    emptyState?: Snippet;
    jump?: ConversationJump | null;
  } = $props();

  let threadElement = $state<HTMLDivElement | null>(null);
  let contentElement = $state<HTMLDivElement | null>(null);
  let reservedSpaceElement = $state<HTMLDivElement | null>(null);
  // A first message is drawn before its conversation exists. This reader never connects.
  const unopenedReader = $derived(new ConversationViewReader(conversationId, lens, false));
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

  /**
   * The geometry update must run synchronously, before the browser paints, or the scroll clamp
   * shows as a flash.
   */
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
      // Native scroll anchoring can already apply this correction, so the forced layout read must
      // come first.
      thread.getBoundingClientRect();
      const after = text && key ? textPresentations.measure(key, text) : null;
      const afterTop = after?.kind === 'ready' ? after.rect.top : row?.getBoundingClientRect().top;
      const target: ThreadTarget = anchorTop !== undefined && afterTop !== undefined
        ? { kind: 'kept', nowAt: afterTop, wantedAt: anchorTop } : { kind: 'stood', scrollTop: plan.top };
      const wanted = resolveTarget(thread, target);
      if (owner === retirementOwner && wanted >= 0 && wanted <= thread.scrollHeight - thread.clientHeight + .01) place(thread, target);
    } finally { correctingRetirement = false; wrote(thread); }
  }
  let newestLineOutOfSight = $state(false);
  let newestLineBelowTheView = $state(false);
  let distanceToEnd = $state(0);
  let viewportHeight = $state(0);
  let lastRowClipped = $state(false);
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
  let threadPlacedState: 'unplaced' | 'provisional' | 'recovering' | 'placed' = 'unplaced';
  function setThreadPlacedState(state: typeof threadPlacedState): void {
    const wasReady = placementReady;
    threadPlacedState = state;
    placementReady = state === 'provisional' || state === 'placed';
    if (!placementReady) controller.forgetPlace();
    else if (!wasReady && threadElement) wrote(threadElement);
  }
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
    // The saved target must be retired before the asynchronous newest admission, or each attempt
    // can fire twice.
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
      // The words are not written yet, so a move up to here is a person's.
      if (streaming && threadElement !== null && canMeasure()) readPlace(threadElement);
      const following = streaming ? !opening() && controller.atEnd
        : messageKey !== null && arrivingMessages.has(messageKey);
      if (streaming && following && controller.question === null && liveArrivalPixels === 0 && threadElement !== null && !conversationMotion(threadElement).active(positionMotion)) {
        // A newly admitted stream row can add a flex gap before its text writes, so settle that
        // layout now; only text growth funds later line moves.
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
            // Native anchoring can apply text growth during the forced layout read, so that
            // native shift must be undone and position writes kept.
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
    if (height < followed.height && placed() && controller.history && pageInUse(thread)) keepFieldInView(thread, followed.height - height);
    followed = { width, height, top: thread.scrollTop, distance: newest - thread.scrollTop };
  }
  /** The answers of a page appear in the message box, and the box grows over the page. The view then
   *  moves as far as the field needs, and never further than the box did. */
  function keepFieldInView(thread: HTMLDivElement, lost: number): void {
    const frame = document.activeElement as HTMLIFrameElement;
    // A page that does not say where its field ends keeps its lower edge.
    const fieldEnd = Number(frame.dataset.fieldEnd ?? Infinity);
    const hidden = frame.getBoundingClientRect().top + fieldEnd + FIELD_GAP_PIXELS - thread.getBoundingClientRect().bottom;
    const by = Math.min(lost, hidden);
    if (by > 0) place(thread, { kind: 'stood', scrollTop: thread.scrollTop + by });
  }

  function place(thread: HTMLDivElement, target?: ThreadTarget): void {
    if (target !== undefined) {
      moveTheThread(thread, resolveTarget(thread, target));
      return;
    }
    if (!canMeasure() || !placed()) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    if (readPlace(thread)) requestReconciliation();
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
    const waiting = controller.question?.phase === 'pending' && dockIsOpening(thread) ? questionElement(thread) : null;
    return waiting ? Math.min(end, geometry.messageStartScrollTop(waiting)) : end;
  }


  function nobodyIsLookingAtTheTab(): boolean {
    return document.visibilityState === "hidden";
  }

  /**
   * A send placed while the dock grows would measure a still-small thread, so placement waits for
   * DOCK_TRANSITION_END with the thread pinned.
   */
  function dockIsOpening(thread: HTMLElement): boolean {
    return thread.closest('[data-conversation-dock-state]')?.hasAttribute('data-conversation-dock-transition') === true;
  }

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
    leavePage();
    cancelTravel();
    cancelTextRestoration();
    viewAnchor = null;
    retirementOwner = null;
    // In Full, replace the previous reply space and inset when the new question is measured,
    // because a shorter layout here clamps scrollTop before the slide.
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

  function wrote(thread: HTMLDivElement): void { controller.wrote(thread.scrollTop, thread.scrollHeight - thread.clientHeight); }

  function onContentChange(): void {
    requestReconciliation();
  }
  let contentObserver: MutationObserver | null = null;
  let shortened = false;
  /** Rows that leave, and a message box that goes back to one line, can make the thread shorter for a
   *  moment. The browser lowers the view then, and nobody moved it. Text that grows cannot do that. */
  function noteContentChange(changes: MutationRecord[]): void {
    shortened ||= changes.some(change => change.removedNodes.length > 0 || change.attributeName === 'data-composer-shape');
  }

  function pageInUse(thread: HTMLDivElement): boolean {
    const focus = document.activeElement;
    return focus instanceof HTMLIFrameElement && thread.contains(focus);
  }
  /** Latest and a send ask for the end. The button of Latest does not take the focus itself. */
  function leavePage(): void {
    if (threadElement && pageInUse(threadElement)) threadElement.focus({ preventScroll: true });
  }

  /** The browser lowered the view, because the thread got shorter. */
  let clamped = false;
  /** Chromium remembers the place from before it lowered the view, and goes back there when the thread
   *  grows again: a new message then moves the page in which a person types. A write to another place
   *  makes it forget. A write of the same place does not. Only a page in use needs this, and the write
   *  stops a scroll that still moves. */
  function forgetOldPlace(): void {
    const thread = threadElement;
    if (!clamped || !thread || !pageInUse(thread)) return;
    clamped = false;
    const top = thread.scrollTop;
    thread.scrollTop = top - 1;
    thread.scrollTop = top;
  }

  function readPlace(thread: HTMLDivElement): boolean {
    if (!placementReady) return false;
    // A read in the middle of an update comes before the observer's own turn.
    const changes = contentObserver?.takeRecords() ?? [];
    if (changes.length > 0) {
      noteContentChange(changes);
      queueMicrotask(onContentChange);
    }
    const before = controller.history;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    const end = geometry.newestLineScrollTop(geometry.read(reservedSpacePixels).newestLineBottomPixels);
    clamped = controller.read(thread.scrollTop, thread.scrollHeight - thread.clientHeight, {
      atEnd: reservedSpacePixels === 0 && actualNewestIsHeld() && Math.abs(thread.scrollTop - Math.max(0, end)) <= 1,
      inPage: pageInUse(thread),
      shortened,
    }) || clamped;
    shortened = false;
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
    if (!threadElement) return;
    // A later height change can cancel a native scroll before its first frame.
    const layer = threadElement.closest('[data-conversation-dock-state="opened"][data-conversation-dock-transition] > .conversation-layer');
    if (layer) conversationMotion(threadElement).finish(layer);
    // Let wheel and touch input continue between batches. A jump needs its full range.
    if (jump && initialRows !== Infinity) {
      // Measure the gesture from the end of the filled page, before the
      // browser applies the key. A prepend otherwise masks an upward step.
      initialRows = Infinity;
      flushSync();
      place(threadElement);
    }
    if (direction !== 'down') reader?.readOn('older');
    if (direction !== 'up') reader?.readOn('newer');
  }
  // Each line ends on the first frame at or after its due time. A following line starts at the
  // due time, or every late frame adds up.
  let replyLineDue = -Infinity;
  /**
   * The move reads its destination again on every frame, so a layout change during the move
   * cannot leave it short.
   */
  async function move(thread: HTMLDivElement, destination: () => number, { followsReplyLine = false, startOffset = 0, current = () => true, afterFrame }: { followsReplyLine?: boolean; startOffset?: number; current?: () => boolean; afterFrame?: () => void } = {}): Promise<boolean> {
    const remaining = thread.scrollTop + startOffset - destination();
    if (!followsReplyLine) replyLineDue = -Infinity;
    if (Math.abs(remaining) < .5) { afterFrame?.(); return true; }
    const now = performance.now();
    const duration = followsReplyLine ? REPLY_LINE_MOVE_MS : CONVERSATION_MOVE_MS;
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
    const shortBy = wanted - (thread.scrollHeight - thread.clientHeight);
    if (shortBy > 0) {
      reservedSpacePixels += Math.ceil(shortBy);
      flushSync();
    }
    place(thread, { kind: 'stood', scrollTop: wanted });
  }

  /**
   * Size the answer room and read the message's place on every frame, so a thread that grows
   * during the slide cannot pull the message down.
   */
  async function slideTheSent(thread: HTMLDivElement, sent: Element): Promise<boolean> {
    const top = controller.question?.dockTop;
    const startOffset = top == null ? 0 : Math.max(0, sent.getBoundingClientRect().top - top);
    return move(thread, () => {
      const message = questionElement(thread) ?? sent;
      const { room, top } = threadGeometry(thread, reservedSpaceElement).sentPlacement(message);
      // The browser clamps scrollTop to the space already in the DOM, so the reserved room must
      // be set before scrolling.
      if (reservedSpacePixels !== room) {
        reservedSpacePixels = room;
        flushSync();
      }
      return top;
    }, { startOffset });
  }

  function moveTheThread(thread: HTMLDivElement, wanted: number): void {
    if (readPlace(thread)) {
      requestReconciliation();
      return;
    }
    const clamped = Math.max(0, Math.min(wanted, thread.scrollHeight - thread.clientHeight));
    if (Math.abs(thread.scrollTop - clamped) >= 0.5) {
      const before = thread.scrollTop;
      thread.scrollTop = clamped;
      if (!correctingRetirement) wrote(thread);
      positionWritesPixels += thread.scrollTop - before;
      followed.distance -= thread.scrollTop - before;
      followed.top = thread.scrollTop;
      // A tab can disappear between motion frames, so remember the line that is on screen.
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
    if (unread.size === 0) {
      belowCount = 0;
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

  let anchorSaveTimer: ReturnType<typeof setTimeout> | null = null;
  function clearScheduledAnchorSave(): void {
    if (anchorSaveTimer !== null) {
      clearTimeout(anchorSaveTimer);
      anchorSaveTimer = null;
    }
  }
  function scheduleLogicalAnchorSave(): void {
    clearScheduledAnchorSave();
    anchorSaveTimer = setTimeout(() => {
      anchorSaveTimer = null;
      const thread = threadElement;
      if (thread && !disposed && canMeasure() && placed()) saveLogicalAnchor(thread);
    }, 150);
  }

  function onThreadScroll(): void {
    const thread = threadElement;
    if (thread === null || correctingRetirement || !canMeasure() || !placed() || latestIntent?.cause === 'restoration-fallback') return;
    readPlace(thread);
    forgetOldPlace();
    if (conversationMotion(thread).active(positionMotion)) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    keepDistanceFromNewest(thread);
    if (controller.history) retireReplySpace(thread);
    takeTheReading(geometry.read(reservedSpacePixels));
    scheduleLogicalAnchorSave();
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
      entryPresentationPending = !placementReady;
      setThreadPlacedState(placementReady ? 'placed' : 'recovering');
      pendingPresentationTarget = null;
      reservedSpacePixels = 0;
    } else {
      leavePage();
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

  function presentationRoots(thread: HTMLDivElement): HTMLElement[] {
    const roots = reader !== null
      ? [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      : [...(contentElement?.querySelector<HTMLElement>(':scope > [data-conversation-transcript]')?.children ?? [])]
        .filter((node): node is HTMLElement => node instanceof HTMLElement);
    return roots.filter(node => node.getBoundingClientRect().height > 0);
  }

  function restorationPresentationReady(thread: HTMLDivElement): boolean {
    if (contentElement === null) return false;
    const viewport = thread.getBoundingClientRect();
    for (const released of contentElement.querySelectorAll<HTMLElement>('[data-visible-content-state="released"]')) {
      const bounds = released.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) return false;
    }
    return presentationReady(contentElement);
  }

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
    const extend = () => {
      // Read the native wheel delta before a prepend changes scrollTop. If the
      // browser has not applied it yet, give it a frame to do so.
      readPlace(thread);
      if (!controller.history && dockIsOpening(thread)) {
        frame = requestAnimationFrame(extend);
        return;
      }
      initialRows = thread.querySelector('[data-more-initial-rows]')
        ? initialRows + TRANSCRIPT_ROWS_PER_FRAME : Infinity;
    };
    let frame = requestAnimationFrame(extend);
    return () => cancelAnimationFrame(frame);
  });
  function visibleTailReady(thread: HTMLDivElement): boolean {
    const box = thread.getBoundingClientRect();
    // While the dock opens, measure the tail at the thread's landing height, so nothing in it
    // loads after the reveal.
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

  /**
   * Measure the scrollbar gutter before every placement, so an open is placed with the same line
   * wraps it is shown with.
   */
  function measureScrollbarGutter(thread: HTMLDivElement): void {
    if (conversationState === "rest" || thread.hidden || thread.closest(".conversation-reader[hidden]") !== null) return;
    const gutter = `${Math.max(0, thread.offsetWidth - thread.clientWidth)}px`;
    // On the shell, because the two edge fades need it too.
    const shell = thread.parentElement!;
    if (shell.style.getPropertyValue("--cv-scrollbar-gutter") !== gutter) shell.style.setProperty("--cv-scrollbar-gutter", gutter);
  }

  function landTheOpen(thread: HTMLDivElement): void {
    if (controller.history && textRestoration?.anchor.content && alignSavedText(thread)) return;
    if (controller.history && viewAnchor !== null){
      const element=restoredAnchorElement(thread);
      if(element){place(thread,{kind:'kept',nowAt:element.getBoundingClientRect().top,wantedAt:thread.getBoundingClientRect().top+viewAnchor.offset});return;}
    }
    place(thread, { kind: 'newest' });
  }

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
        const intent = latestIntent;
        const gesture = gestureGeneration;
        let followingMore = false;
        let provisionalNewest = false;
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
        if (readPlace(thread)) { dirty = true; continue; }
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
            if (!entryWaitExpired()) return;
            provisionalNewest = true;
            pendingPresentationTarget = target;
          } else pendingPresentationTarget = null;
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
          // A pinned send must not move down when old room drains, so placement waits for the
          // dock transition end.
          place(thread);
        } else if ((movement === 'recover' || movement === 'jump') && isCurrentLatest(intent) && intent?.admitted) {
          retirementOwner = intent;
          const latest: ThreadTarget = { kind: 'newest', clearOfTheRoom: true };
          let completed = true;
          if (movement === 'recover') {
            place(thread, latest);
            retireReplySpace(thread, true, true);
          } else completed = await move(thread, () => resolveTarget(thread, latest), {
            current: () => isCurrentLatest(intent) && retirementOwner === intent,
            afterFrame: () => retireReplySpace(thread, true, true),
          });
          if (!completed || !isCurrentLatest(intent) || thread !== threadElement) return;
          await tick();
          if (!isCurrentLatest(intent) || thread !== threadElement) return;
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
          if (movement === 'recover') {
            await tick();
            if (!isCurrentLatest(intent) || thread !== threadElement || !canMeasure()) return;
            // Recovery must stay active until the final row presents, or saved text demand
            // revives and misplaces the view.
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
          // The restoration attempt must settle before the exact-address proof, or the wrong
          // scroll position shows.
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
          // Wait for the Latest control to leave the DOM before returning focus to the thread.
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

  /**
   * A $effect.pre runs before the DOM update, so it reads the thread as it was before this update
   * is written.
   */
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
      // The new rows are not written yet, so any move up to here is a person's.
      if (threadElement && canMeasure()) readPlace(threadElement);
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
      if (wanted === "rest") {
        // A restored reader stays idle. Its anchor already has a full page.
        if (reader?.entryPhase === 'complete') initialRows = INITIAL_TRANSCRIPT_ROWS;
        cancelTravel();
        controller.open(false);
      }
      if (previous === "rest" && wanted !== "rest") {
        if (textRestoration !== null) cancelTextRestoration();
        if (viewAnchor !== null && !viewAnchor.following) viewAnchor = null;
        cancelTravel();
        controller.openDock();
        retirementOwner = null;
        reservedSpacePixels = 0;
        retainedTopInset = null;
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
    // The dock can mark its host after this thread mounts, so listen on window;
    // DOCK_TRANSITION_END bubbles.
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
    contentObserver = new MutationObserver((changes) => {
      noteContentChange(changes);
      onContentChange();
    });
    contentObserver.observe(content, {subtree:true, childList:true, attributes:true, attributeFilter:["data-conversation-accepted", "data-conversation-sending", "aria-busy", "data-markdown-rendering", "data-visible-content-state", "data-visible-content-restoring"]});
    const pane = thread.closest('[data-conversation-pane]');
    if (pane) contentObserver.observe(pane, {subtree:true, attributes:true, attributeFilter:["data-composer-shape"]});
    observer.observe(thread);
    observer.observe(content);
    return () => { window.removeEventListener('keydown', onFind); thread.removeEventListener('conversation-text-presentation', onTextPresentation); window.removeEventListener(DOCK_TRANSITION_END, onDockTransitionEnd); observer.disconnect(); contentObserver?.disconnect(); contentObserver = null; stopFollowing(); conversationMotion(thread).cancel(positionMotion); };
  });

  onMount(() => {
    const onVisible = (): void => {
      syncRestorationWait();
      if (document.visibilityState === "visible" && dirty) requestReconciliation();
    };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusin", onFocusIn);
    // The window gets the focus back when a person leaves a page in the thread.
    window.addEventListener("focus", requestReconciliation);
    // And loses it when a person goes into one.
    window.addEventListener("blur", forgetOldPlace);
    const flushAnchor = () => {
      if (anchorSaveTimer !== null) {
        clearScheduledAnchorSave();
        const thread = threadElement;
        if (thread && !disposed && canMeasure() && placed()) saveLogicalAnchor(thread);
      }
    };
    const onVisibilityHide = () => {
      if (document.visibilityState === "hidden") flushAnchor();
    };
    window.addEventListener("pagehide", flushAnchor);
    document.addEventListener("visibilitychange", onVisibilityHide);
    return () => {
      flushAnchor();
      window.removeEventListener("pagehide", flushAnchor);
      document.removeEventListener("visibilitychange", onVisibilityHide);
      disposed = true;
      resetEntryWait();
      controller.open(false);
      stopRestorationWait();
      releaseTextRestoration(textRestoration);
      generation += 1;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("focus", requestReconciliation);
      window.removeEventListener("blur", forgetOldPlace);
    };
  });

  $effect(() => {
    if (lens !== "focus" || !contentElement || !placementReady || conversationState === "rest") return;
    const thread = threadElement;
    if (thread && controller.atEnd) return watchFocusMotion(contentElement,
      (before, after) => controller.allowFocusMotion(before, after, dockIsOpening(thread)));
  });

  // The stable scrollbar gutter pulls the transcript in by its width, so the scroller reaches
  // past the column by that width.
  $effect(() => {
    const thread = threadElement;
    if (thread === null || conversationState === "rest") return;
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

<div class="chat-thread-shell" data-at-top={atTheTop ? "true" : "false"} data-more-below={newestLineBelowTheView || newerHistory ? "true" : "false"}>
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
  >
    <div class="chat-thread-content" data-conversation-content bind:this={contentElement}>
    {#if emptyState && rows.length === 0 && outgoingMessages.length === 0}
      {@render emptyState()}
    {/if}
    {#key reader === null}
      <ProjectedTranscript {initialRows} {controller} {activityUncertain} {cloudLine} {destinationName} reader={reader ?? unopenedReader} {models} {ownSenderLabel} {outgoingMessages} {withdrawnDisplayIds} {onStopDrawingMessage} {onSendAgain}/>
    {/key}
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
  /* An open card reaches one step past the text, and its line stands outside of it. On the right,
     the gutter of the scrollbar can already give the room for that line. */
  .chat-thread-shell { --thread-end: max(var(--cv-s2), var(--cv-s3) - var(--cv-scrollbar-gutter, 0px)); }
  .chat-thread {
    margin-inline: calc(-1 * var(--cv-s3)) calc(-1 * (var(--thread-end) + var(--cv-scrollbar-gutter, 0px)));
    padding-inline: var(--cv-s3) var(--thread-end);
  }
  /* The gutter keeps its final width throughout. Reveal a thumb only at its real size. */
  @media (hover: hover) and (pointer: fine) and (forced-colors: none) {
    .chat-thread[data-initial-rows] { scrollbar-color: transparent transparent; }
  }
  /* Fade just the edges over the canvas. A full-thread mask recomposites the
     whole transcript on every frame of a 12px spinner, and a :has() here
     restyles the thread for every streamed word. */
  .chat-thread-shell::before, .chat-thread-shell::after {
    position: absolute;
    inset-inline: calc(-1 * var(--cv-s3)) calc(-1 * var(--thread-end));
    z-index: 1;
    pointer-events: none;
  }
  .chat-thread-shell[data-at-top="false"]::before {
    content: "";
    top: 0;
    height: clamp(0px, 40% - 24px, 40px);
    background: linear-gradient(to bottom, var(--cv-canvas), color-mix(in srgb, var(--cv-canvas) 65%, transparent) 40%, transparent);
  }
  .chat-thread-shell[data-more-below="true"]::after {
    content: "";
    bottom: 0;
    height: 16px;
    background: linear-gradient(to top, var(--cv-canvas), transparent);
  }
  .chat-thread-content:has(> :global([data-conversation-empty])) { flex: 1 0 auto; justify-content: center; }
  /* Answer room is not content and never shrinks to make room for content. Keep it out of the
     browser's choice of scroll anchor. */
  .c2-reserved { flex: none; overflow-anchor: none; }
</style>
