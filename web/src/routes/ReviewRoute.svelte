<script lang="ts">
  import { onDestroy, untrack, setContext } from "svelte";
  import { is_brief_field } from "../../../server/shared/workflow";
  import { createQueries, createQuery } from "@tanstack/svelte-query";
  import type { ViewerTarget } from "../lib/filePreview";
  import { createArtifactOnThePage } from "../lib/artifactOnThePage.svelte";
  import { proposalAnswers } from "../lib/htmlAnswersKept.svelte";
  import { viewerFades } from "../lib/artifactViewer.svelte";
  import ArtifactPreview from "../components/ArtifactPreview.svelte";
  import { navigationWorkingAgentCount, reviewProposalDetailMatches, reviewProposalIdentity } from "../lib/navigation/presentation";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { NavigationReviewItem as ReviewItem, ReviewAskItem, ReviewMessageItem, NavigationReviewTicketItem } from "../lib/types";
  import ResourceState from "../components/ResourceState.svelte";
  import ReviewTicketCard from "../components/ReviewTicketCard.svelte";
  import ReviewProposalCard from "../components/ReviewProposalCard.svelte";
  import ReviewMessageCard from "../components/ReviewMessageCard.svelte";
  import ReviewMessagesCard from "../components/ReviewMessagesCard.svelte";
  import ReviewAskCard from "../components/ReviewAskCard.svelte";
  import ReviewFinalState from "../components/ReviewFinalState.svelte";
  import ReviewProposalRead from "../components/ReviewProposalRead.svelte";
  import ReviewDeck from "../components/ReviewDeck.svelte";
  import ReviewCount from "../components/ReviewCount.svelte";
  import ReviewFinalSquare from "../components/ReviewFinalSquare.svelte";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { reviewSeams, type ReviewSeamView } from "../lib/stage/seams";
  import { Deck, DECK_CONTEXT, FINAL_VIEW, deckLayerIn, deckLayerOut, deckPartOut, partSlots } from "../lib/review/deckMotion";
  import { finishRun, runShown, withArrivals, withLateMessages, type MessageRun } from "../lib/review/arrivals";
  import { gatherLateDrafts } from "../lib/review/lateDrafts";
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { reviewItemHref } from "../lib/review/itemHref";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../lib/review/return";
  import { askKey, heldByQueue, itemKey, projectWebReviewQueue, skipShownByQueue, skipTargetShown, type WebReviewCard } from "../lib/review/queue";
  import { decisions, returnedDecisions } from "../lib/review/decision";
  import { reviewSkips, skipCard } from "../lib/review/skipStore.svelte";
  import { readMark, readMarks } from "../lib/review/readMarks.svelte";
  import { cardReads, messagesOf, reviewMessages, reviewQuestion } from "../lib/review/prepare";
  import { reviewOutbox } from "../lib/review/outbox.svelte";
  import { queries } from "../lib/queryCatalogue";
  import type { WorkspaceTicket } from "../lib/ticketWorkspace/contracts";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import { buildLifecycle, finalApprovalFor } from "../lib/lifecycle";
  import { approvalWords } from "../../../server/tickets/logic/status_presentation";
  import { queryClient } from "../lib/queryClient";
  import { revisionCheckGoing } from "../lib/resourceVersions/refresh";
  import { retryLiveSocket } from "../lib/liveSocket";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, reviewPlaceFacts, reviewPlaceOwner, type ReviewPassAction } from "../lib/review/pass";
  import { chooseShown, reconcileShown, sameShown, type ReviewShown } from "../lib/review/shown";
  import { leaveReview, returnToReview, scrollBackTo, withKeptMessages, withoutMessages, type KeptMessages, type ReviewPass } from "../lib/review/returnPlace";
  import { staffOf } from "../lib/reviewPage/facts";
  import type { ReviewSummary } from "../lib/navigation/contracts";
  import { registerShortcut } from "../lib/keyboard/layer.svelte";
  import { isTextBox, shortcutCaps, type ShortcutId } from "../lib/keyboard/shortcuts";
  import { isPageBox, pageBox } from "../lib/keyboard/pageBox";

  let { selection, request = null, onTicket }: {
    selection: number;
    /** Show this Ticket's card, for a decision that came back. */
    request?: { ticketId: string; at: number } | null;
    /** The Ticket whose card is on screen. */
    onTicket?: (id: string | null) => void;
  } = $props();

  /** How long the next card's note is awaited after a decision made from the note. */
  const NOTE_FOLLOW_WAIT_MS = 3000;
  /** How many waiting cards are read before their turn. */
  const READ_AHEAD = 6;
  /** How long a read of the queue can wait before the screen counts as out of date. */
  const LATE_ANSWER_MS = 2000;

  // Single server-owned Review queue, kept live by the shared change signal and revision check.
  // Without this, a queue that ReviewAhead holds reports a read here that never starts.
  const held = queryClient.getQueryCache().find({ queryKey: queries.reviewQueue().queryKey });
  const refetchOnMount = held?.isActive() ? held.state.status === 'error' && 'always' : undefined;
  const reviewQueueQuery = createQuery(() => ({ ...queries.reviewQueue(), ...(refetchOnMount === undefined ? {} : { refetchOnMount }) }));

  // Review is one page, so every way back to it opens where the owner left it.
  const back = returnToReview();
  let shown = $state.raw<ReviewShown>(back?.place.shown ?? { kind: 'end' });
  let kept = $state.raw<KeptMessages | null>(back?.kept ?? null);
  const keptReads = createQueries(() => ({ queries: Object.entries(kept?.from ?? {}).map(([conversationId, from]) => queries.unansweredMessages(conversationId, from)) }));
  // A reply on another device finishes a kept message, and so does the end of its Ticket. The queue cannot tell.
  const keptOpen = $derived(keptReads.reduce((rest, { data }) => data && !data.messages.length ? withoutMessages(rest, data.conversationId) : rest, kept));
  const keptHere = $derived(keptOpen && shown.kind === 'card' && shown.key === keptOpen.card.key ? keptOpen : null);

  // Cards skipped in this pass. They stay hidden until the next pass starts.
  let skippedInVisit = $state<Record<string, boolean>>(back?.place.skippedInVisit ?? {});
  // Which pass this is, and the cards it holds if it is not over the new ones. The set stays as it was when the pass began.
  let pass = $state.raw<ReviewPass>(back?.place.pass ?? 'new');
  let passKeys = $state<ReadonlySet<string>>(back?.place.passKeys ?? new Set());

  // The parts that a reply or an answer keeps busy: a message by its part, an ask by its conversation.
  let busyParts = $state<Record<string, boolean>>({});

  let screenElement = $state<HTMLElement | null>(null);
  let returning = $state(false);
  let returnError = $state<unknown>(null);
  let finalMessageBusy = $state(false);

  // A card can stay on screen while the queue cannot be read, and its press must still be saved.
  let lastScope: string | null = null;
  const skipScope = $derived(reviewQueueQuery.data?.available ? (lastScope = reviewQueueQuery.data.scope) : lastScope);
  $effect(() => {
    const queue = reviewQueueQuery.data;
    if (skipScope === null || !queue?.available) return;
    const held = heldByQueue(queue);
    untrack(() => {
      reviewSkips.settle(skipScope, (skip, acceptedAt) => skipShownByQueue(queue, skip, acceptedAt));
      readMarks.settle(skipScope, ({ conversationId }) => !held.conversations.has(conversationId));
      decisions.settle((identity) => held.proposals.has(identity));
    });
  });

  const outbox = $derived(reviewOutbox(skipScope));
  const projected = $derived(projectWebReviewQueue(reviewQueueQuery.data, outbox));

  // A decision that came back is the next card. The card on screen stays.
  const cameBack = $derived(new Set($returnedDecisions.map(({ ticketId }) => `ticket:${ticketId}`)));
  const cards = $derived([...withKeptMessages(projected.cards, keptHere)].sort((a, b) => Number(cameBack.has(b.key)) - Number(cameBack.has(a.key))));
  const cardsByKey = $derived(new Map(cards.map((card) => [card.key, card])));
  // The working count is global and lives on the navigation stream. It shows only while that stream is current.
  const navigation = navigationApplication();
  const runningWorkerCount = $derived(navigationWorkingAgentCount(navigation?.selectors.effective));

  // Query has finished its first read (whether available, empty, or unavailable).
  const queueLoaded = $derived(!reviewQueueQuery.isPending);
  // A cached queue keeps the open card and file in place, but cannot confirm the counts after a failed read.
  const queueAvailable = $derived(projected.available);
  const finalSummary = $derived<ReviewSummary | null>(reviewQueueQuery.isError ? null : projected.summary);

  // The deck: the one thing on screen moves out and the next moves in. See lib/review/deckMotion.
  const deck = new Deck();
  setContext(DECK_CONTEXT, deck);
  let finalPage = $state<HTMLElement | null>(null);
  let layerElement = $state<HTMLElement | null>(null);
  let coverEpoch = $state(0);
  let layerOpening = $state(0);

  /** Not part of this pass: skipped in this visit, or in the wrong pass. */
  function hidden(card: WebReviewCard): boolean {
    if (skippedInVisit[card.key]) return true;
    return pass === 'new' ? card.skipped : !passKeys.has(card.key);
  }
  function cardsOf(next: ReviewPass, all: readonly WebReviewCard[]): WebReviewCard[] {
    return all.filter((card) => typeof next === 'object' ? staffOf(card) === next.staff : card.skipped === (next === 'skipped'));
  }

  function holdsProposal(item: ReviewItem, ticket: WorkspaceTicket | undefined): boolean {
    return Boolean(item.review_item_type === 'ticket' && item.proposal && ticket && !isBrokenTicket(ticket) && reviewProposalDetailMatches(item.proposal, ticket));
  }

  function readAhead(item: ReviewItem): Promise<unknown> {
    const { proposals, messages, questions } = cardReads(item);
    return Promise.allSettled([
      ...proposals.filter(({ queryKey }) => !holdsProposal(item, queryClient.getQueryData(queryKey)?.body)).map((read) => queryClient.fetchQuery(read)),
      ...messages.map((read) => queryClient.fetchQuery(read)),
      ...questions.map((read) => queryClient.fetchQuery(read)),
    ]);
  }

  // Review pressed on Review shows the summary. Only a pass selection starts the queue.
  const openedAt = untrack(() => selection);
  $effect(() => {
    if (selection === openedAt) return;
    shown = { kind: 'end' };
    returnError = null;
  });
  let heldFile = $state<ViewerTarget | null>(null);
  // The card a file is fading back to, while it holds still (see afterTheFile).
  let landingCard = $state.raw<ReviewItem | null>(null);
  const landing = $derived(landingCard !== null);

  // A card that leaves the queue by itself gives way to the next one in the same step. A step with
  // no card would put an empty page on the deck.
  // Under a file the card stays until the file goes (see afterTheFile).
  const shownNow = $derived(queueAvailable && !heldFile && !landing ? reconcileShown(shown, choiceQueue(), (key) => cardsByKey.has(key)) : shown);
  const currentCard = $derived.by<WebReviewCard | null>(() => {
    if (!queueAvailable || shownNow.kind !== 'card') return null;
    return cardsByKey.get(shownNow.key) ?? null;
  });
  let lastItem: ReviewItem | null = null;
  const currentItem = $derived.by<ReviewItem | null>(() => {
    if (landingCard) return landingCard;
    if (currentCard) return lastItem = currentCard.item;
    return heldFile ? lastItem : null;
  });
  type CardPart = { id: string; origin: string; ask?: ReviewAskItem; proposal?: NonNullable<NavigationReviewTicketItem["proposal"]>; message?: { item: ReviewMessageItem; run: MessageRun; replyReadsThrough: number } };
  const showFinal = $derived(queueLoaded && !landing && (shownNow.kind === 'end' || !queueAvailable));

  let heldRuns = $state.raw(back?.place.messageRuns ?? null);
  const messageRuns = $derived.by(() => {
    if (showFinal) return null;
    return currentItem ? withLateMessages(heldRuns, itemKey(currentItem), messagesOf(currentItem)) : heldRuns;
  });
  $effect.pre(() => { heldRuns = messageRuns; });

  const messagePartId = (conversation: string, after: number) => `message:${conversation}:${after}`;
  function messageParts(message: ReviewMessageItem): CardPart[] {
    const conversation = message.conversation_id;
    return (messageRuns?.runs[conversation] ?? []).filter(({ finished }) => !finished).map((run) => {
      const id = messagePartId(conversation, run.after);
      return { id, origin: id, message: { item: message, run, replyReadsThrough: finishRun(messageRuns!, conversation, run.after).readThrough ?? 0 } };
    });
  }
  /** The parts of the card in the order of the queue. */
  function partsOf(item: ReviewMessageItem | NavigationReviewTicketItem): CardPart[] {
    if (item.review_item_type === 'message') return messageParts(item);
    const { ask, proposal, messages } = item;
    const askId = ask && `ask:${askKey(ask)}`;
    const proposalId = proposal && `proposal:${reviewProposalIdentity(proposal)}`;
    return [
      ...(ask && askId ? [{ id: askId, origin: `ask:${ask.conversation_id}`, ask }] : []),
      ...(proposal && proposalId ? [{ id: proposalId, origin: "proposal", proposal }] : []),
      ...messages.flatMap(messageParts),
    ];
  }
  const numberParts = partSlots();
  let lastArrivals = back?.place.arrivals ?? null;
  const arrivals = $derived.by(() => {
    if (currentItem && currentItem.review_item_type !== 'ask' && !showFinal)
      lastArrivals = withArrivals(lastArrivals, itemKey(currentItem), partsOf(currentItem).map(({ id }) => id));
    else if (currentItem || showFinal) lastArrivals = null;
    return lastArrivals;
  });
  const cardParts = $derived.by(() => {
    // Read first: a derived value that nothing reads does not forget the card that left.
    const order = arrivals;
    if (!currentItem || currentItem.review_item_type === 'ask' || !order) return [];
    const parts = new Map(partsOf(currentItem).map((part) => [part.id, part]));
    return numberParts(order.groups.flat().flatMap((id) => parts.get(id) ?? []));
  });
  const topPart = $derived(cardParts.at(0));
  const messageBusy = $derived.by(() => {
    const ask = currentItem?.review_item_type === 'ask' ? currentItem : currentItem?.review_item_type === 'ticket' ? currentItem.ask : null;
    return Boolean((ask && busyParts[ask.conversation_id]) || cardParts.some(({ id }) => busyParts[id]));
  });

  // The reply box of a late message goes with its card. What it still holds moves to the owner's draft.
  let lateBoxes = new Map<string, { owner: SendOwner; live: number[] }>();
  $effect(() => {
    if (!currentItem && !showFinal) return;
    const boxes = new Map((currentItem ? messagesOf(currentItem) : []).map(({ conversation_id, owner_kind, owner_id }) => [conversation_id, {
      owner: { kind: owner_kind, id: owner_kind === 'chief' ? 'chief' : owner_id },
      live: (messageRuns?.runs[conversation_id] ?? []).filter(({ after, finished }) => after > 0 && !finished).map(({ after }) => after),
    }]));
    const before = lateBoxes;
    lateBoxes = boxes;
    for (const [conversation, { owner }] of before) if (!boxes.has(conversation)) void gatherLateDrafts(owner, []).catch(() => undefined);
    for (const [conversation, { owner, live }] of boxes)
      if (before.get(conversation)?.live.join() !== live.join()) void gatherLateDrafts(owner, live).catch(() => undefined);
  });
  // The key hints stand below the parts that arrived with the top part.
  const keysBelow = $derived(arrivals?.groups[0]?.at(-1));

  const passActionDisabled = $derived(returning || (showFinal ? finalMessageBusy : messageBusy));
  const reviewNew = $derived<ReviewPassAction | null>(finalSummary?.new && (showFinal || pass !== 'new')
    ? { label: NEW_RETURN_LABEL, phoneLabel: 'New', shortcut: 'reviewNew', run: () => void startPass('new'), disabled: passActionDisabled }
    : null);
  const reviewSkipped = $derived<ReviewPassAction | null>(finalSummary?.skipped && (showFinal || pass !== 'skipped')
    ? { label: SKIPPED_RETURN_LABEL, shortcut: 'reviewSkipped', run: () => void startPass('skipped'), disabled: passActionDisabled }
    : null);
  setContext(REVIEW_PASS_CONTEXT, {
    // Only the way back to the new cards. The skipped cards start from the final page.
    action: () => pass === 'new' ? null : reviewNew,
    refresh: () => outOfDate || refreshing ? { run: () => void refresh(), busy: refreshing, disabled: passActionDisabled || refreshing } : null,
  });

  let refreshing = $state(false);
  // After a sleep the check can wait on a dead connection.
  let answerLate = $state(false);
  const awaitingAnswer = $derived($revisionCheckGoing || reviewQueueQuery.isFetching);
  $effect(() => {
    if (!awaitingAnswer) return;
    const timer = setTimeout(() => { answerLate = true; }, LATE_ANSWER_MS);
    return () => { clearTimeout(timer); answerLate = false; };
  });
  // A card that another device skipped stays on screen.
  const outOfDate = $derived(!reviewQueueQuery.isPending &&
    (reviewQueueQuery.isError || answerLate || (!showFinal && pass === 'new' && currentCard?.skipped === true)));

  const waitingCards = $derived(cards.filter((card) => !hidden(card)));
  // The same oldest eligible card that chooseShown will select. Keep the proposal
  // observed across the handoff so its revision stays live and mount reuses the read.
  const nextItem = $derived.by(() => {
    if (!currentCard) return;
    const next = chooseShown(choiceQueue(), currentCard.key);
    return next.kind === 'card' ? cardsByKey.get(next.key)?.item : undefined;
  });
  // The cards after it are read too, so the User can decide on through a drop.
  const proposals = $derived([...new Map([currentItem, nextItem, ...(currentCard ? waitingCards.slice(0, READ_AHEAD).map((card) => card.item) : [])].flatMap(item =>
    item?.review_item_type === 'ticket' && item.proposal ? [[reviewProposalIdentity(item.proposal), item.proposal] as const] : [])).values()]);
  // The shown proposal's workflow says whether its approval ends the Ticket. The card reads the same answer.
  const proposalReads = createQueries(() => ({ queries: proposals.map((proposal) => queries.workspaceTicket(proposal.ticket_id)) }));
  const approvalEnds = $derived.by(() => {
    if (currentItem?.review_item_type !== "ticket" || !currentItem.proposal) return false;
    const ticket = proposalReads[0]?.data;
    if (!ticket || isBrokenTicket(ticket)) return false;
    return finalApprovalFor(buildLifecycle(ticket.workflow), ticket.stage);
  });
  createQueries(() => ({ queries: (nextItem ? messagesOf(nextItem) : []).map(reviewMessages) }));
  createQueries(() => {
    const ask = nextItem?.review_item_type === 'ticket' ? nextItem.ask : nextItem?.review_item_type === 'ask' ? nextItem : null;
    return { queries: (ask ? [ask] : []).map(reviewQuestion) };
  });

  // The top line's place: the shown card's owner, and "Review" on the final page.
  const placeFacts = $derived(reviewPlaceFacts(showFinal ? null : currentItem,
    navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective).ticketMastheadsById : undefined));
  const placeOwner = $derived(reviewPlaceOwner(showFinal ? null : currentItem,
    navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective).ticketMastheadsById : undefined));
  setContext(REVIEW_PLACE_CONTEXT, { facts: () => placeFacts, owner: () => placeOwner });

  function choiceQueue() {
    return {
      waiting: cards.filter((card) => !hidden(card)),
      keyOf: (card: WebReviewCard) => card.key,
      lastWindow: true,
    };
  }

  function chooseNext(leaving: string): void {
    if (shown.kind === 'card' && shown.key === leaving) shown = chooseShown(choiceQueue(), leaving);
  }

  // Reconcile shown card against the server queue. A card that left the server queue (read,
  // decided, answered, settled, backlogged, or deleted elsewhere) leaves immediately.
  $effect(() => {
    if (!queueLoaded || returning || landingCard || heldFile) return;
    if (!queueAvailable) {
      if (shown.kind !== 'end') untrack(() => { shown = { kind: 'end' }; });
      return;
    }
    const next = shownNow;
    if (!sameShown(untrack(() => shown), next)) shown = next;
  });

  async function readQueue() {
    const result = await reviewQueueQuery.refetch();
    if (result.error) throw result.error;
    // The queue read has its own connection. The check that still waits is on a dead socket.
    if (answerLate && $revisionCheckGoing) retryLiveSocket();
    return result.data;
  }

  /** The newest queue in place: the summary stays, and a pass starts again. */
  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      if (!showFinal) return await startPass(pass, true);
      returnError = null;
      await readQueue();
    } catch (error) {
      returnError = error;
    } finally {
      refreshing = false;
    }
  }

  async function startPass(next: ReviewPass, readFirst = outOfDate || reviewQueueQuery.isFetching): Promise<void> {
    if (returning) return;
    returning = true;
    returnError = null;
    const selectedAt = selection;
    try {
      const queue = readFirst ? await readQueue() : reviewQueueQuery.data;
      if (selection !== selectedAt) return;
      const fresh = projectWebReviewQueue(queue, outbox);
      if (!fresh.available) throw new Error('Review queue is unavailable');
      pass = next;
      const waiting = cardsOf(next, fresh.cards);
      passKeys = new Set(waiting.map((card) => card.key));
      skippedInVisit = {};
      const first = chooseShown({ waiting, keyOf: (card) => card.key, lastWindow: true }, null);
      // Every later card is read while the card before it shows. The first one is read here, so
      // it too arrives with what it shows and does not grow while it fades in.
      const firstItem = first.kind === 'card' ? waiting.find((card) => card.key === first.key)?.item : undefined;
      if (firstItem) await readAhead(firstItem);
      if (selection !== selectedAt) return;
      keysOn = null;
      shown = first;
    } catch (error) {
      if (selection === selectedAt) returnError = error;
    } finally {
      returning = false;
    }
  }

  // A decision, reply or Skip made under a file. If it finished the card, the file goes under the
  // next one. If not, the file goes back to the card, which holds still before a part leaves.
  async function afterTheFile(apply: () => void, exit: 'under' | 'drop'): Promise<void> {
    if (!heldFile || landing) { apply(); return; }
    if (exit === 'under' || !viewerFades() || !currentItem) {
      deck.layerExit = exit;
      // The card behind the file must not show.
      if (exit === 'under') screenElement?.querySelector<HTMLElement>("[data-deck-item]:not([data-deck-leaving])")?.style.setProperty("visibility", "hidden");
      void artifact.close(exit === 'drop');
      apply();
      return;
    }
    landingCard = currentItem;
    try {
      await artifact.close();
      const hold = getComputedStyle(document.documentElement).getPropertyValue('--motion-fast').trim();
      await new Promise((resolve) => setTimeout(resolve, (parseFloat(hold) || 0) * (hold.endsWith('ms') ? 1 : 1000)));
    } finally {
      landingCard = null;
      apply();
    }
  }

  /** The newest message that the owner saw in each conversation. One that came in behind an open file is not seen. */
  function shownThrough(): Record<string, number> {
    return Object.fromEntries(Object.entries(messageRuns?.runs ?? {}).map(([conversation, runs]) => [conversation, Math.max(0, ...runs
      .filter(({ after, finished }) => finished || !artifact.shown || partsBeforeFile.has(messagePartId(conversation, after)))
      .map(({ through }) => through ?? 0))]));
  }

  function skip(item: ReviewItem): void {
    if (messageBusy || landing) return;
    const key = itemKey(item);
    const card = cardsByKey.get(key);
    // Taken at the press: closing a file mounts the card again, and it reads its messages anew.
    const target = card ? skipTargetShown(card.skipTarget, shownThrough()) : null;
    void afterTheFile(() => {
      keysOn = null;
      if (skipScope !== null && target) skipCard(skipScope, target);
      skippedInVisit = { ...skippedInVisit, [key]: true };
      chooseNext(key);
    }, 'under');
  }

  function openTicket(item: ReviewItem): void {
    if (messageBusy) return;
    window.location.hash = reviewItemHref(item);
  }

  function messageResolved(partId: string, conversationId: string, after: number, serverHas: number | null): void {
    const item = currentItem;
    const leaves = cardParts.every(({ id }) => id === partId);
    void afterTheFile(() => {
      keysOn = null;
      if (heldRuns?.runs[conversationId]) {
        const { runs, readThrough } = finishRun(heldRuns, conversationId, after);
        heldRuns = runs;
        if (readThrough !== null) {
          if (skipScope !== null)
            readMarks[serverHas !== null && serverHas >= readThrough ? "accept" : "add"](skipScope, conversationId, readMark(conversationId, readThrough));
          kept = withoutMessages(kept, conversationId);
        }
      }
      if (item && leaves) chooseNext(itemKey(item));
      busyParts = { ...busyParts, [partId]: false };
      void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  function askResolved(ask: ReviewAskItem): void {
    const item = currentItem;
    const leaves =
      item?.review_item_type === 'ask'
        ? askKey(item) === askKey(ask)
        : item?.review_item_type === 'ticket' &&
          !item.proposal &&
          item.messages.length === 0 &&
          item.ask !== null &&
          askKey(item.ask) === askKey(ask);
    void afterTheFile(() => {
      keysOn = null;
      if (item && leaves) chooseNext(itemKey(item));
      busyParts = { ...busyParts, [ask.conversation_id]: false };
      void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  function partBusyChanged(busy: boolean, part: string): void {
    if (Boolean(busyParts[part]) !== busy) busyParts = { ...busyParts, [part]: busy };
  }

  function proposalResolved(identity: string, waits: boolean): void {
    const item = currentItem;
    const leaves =
      item?.review_item_type === 'ticket' &&
      item.proposal !== null &&
      reviewProposalIdentity(item.proposal) === identity &&
      item.messages.length === 0 &&
      !item.ask;
    void afterTheFile(() => {
      keysOn = null;
      if (item && leaves) chooseNext(itemKey(item));
      if (!waits) void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  const artifact = createArtifactOnThePage({
    shown: () => heldFile,
    keep: (file) => { heldFile = file; },
    conversationState: () => "rest",
    dismissConversation: () => undefined,
    root: () => screenElement,
  });
  // The card left the queue under its file: decided on another device, or a decision that waits.
  $effect(() => {
    if (!heldFile || landing || !queueAvailable || shown.kind !== 'card' || cardsByKey.has(shown.key)) return;
    untrack(() => void afterTheFile(() => {}, 'under'));
  });
  let artifactCardKey: string | null = null;
  $effect(() => {
    const key = !showFinal && currentItem ? itemKey(currentItem) : null;
    const file = heldFile;
    untrack(() => {
      if (file && artifactCardKey !== null && key !== artifactCardKey) artifact.close();
      artifactCardKey = key;
    });
  });

  /** One card. The other new ones follow it, or the other skipped ones if it was skipped. */
  function showCard(card: WebReviewCard): void {
    pass = card.skipped ? 'skipped' : 'new';
    passKeys = new Set(cardsOf(pass, cards).map((each) => each.key));
    skippedInVisit = Object.fromEntries(Object.entries(skippedInVisit).filter(([key]) => key !== card.key));
    shown = { kind: 'card', key: card.key };
  }

  // "Open it" on the connection card. With no card here, another Reviewer has the proposal now.
  let requested: number | null = null;
  $effect(() => {
    if (!request || request.at === requested || !queueLoaded || returning) return;
    const { ticketId, at } = request;
    const card = cardsByKey.get(`ticket:${ticketId}`);
    requested = at;
    untrack(() => {
      if (!card) { window.location.hash = workspaceAddress({ kind: 'ticket', id: ticketId }); return; }
      showCard(card);
    });
  });
  $effect(() => { onTicket?.(!showFinal && currentItem?.review_item_type === 'ticket' ? currentItem.ticket_id : null); });
  $effect(() => () => onTicket?.(null));

  const viewKey = $derived(showFinal ? FINAL_VIEW : currentItem ? itemKey(currentItem) : 'none');
  let opened = $state(false);
  $effect.pre(() => { if (viewKey !== 'none') opened = true; });

  let rootElement = $state<HTMLElement | null>(null);
  let cardScroll = 0;
  $effect.pre(() => { void viewKey; cardScroll = 0; });
  function cardScrolled({ target }: Event): void {
    if (target instanceof HTMLElement && target.matches("[data-deck-scroll]") && !target.closest("[data-deck-place]")?.querySelector("[data-deck-leaving]")) cardScroll = target.scrollTop;
  }
  let stopReturn: (() => void) | null = null;
  let lastView: string | null = null;
  $effect(() => {
    if (viewKey === 'none') return;
    untrack(() => {
      stopReturn?.();
      stopReturn = back?.place.scroll && lastView === null && viewKey === back.place.card?.key ? scrollBackTo(rootElement!, back.place.scroll) : null;
      lastView = viewKey;
    });
  });
  onDestroy(() => {
    stopReturn?.();
    leaveReview({ shown: shownNow, card: currentCard, scroll: cardScroll, pass, passKeys, skippedInVisit, arrivals, messageRuns }, keptHere);
  });

  // Character (DESIGN.md): the count of cards left, top right; the seams show what is on screen
  // (lib/stage/seams.ts decides their colour, crossfade and pulse); the final page has a cut-out
  // square.
  const avatars = createQuery(() => queries.avatars());
  const seams = $derived.by<ReviewSeamView>(() => {
    if (viewKey === "none") return null;
    if (showFinal) return { final: finalSummary?.new ? "new" : "quiet" };
    const card = cardsByKey.get(viewKey);
    return { card: viewKey, colour: card ? seamColourOf(card.manager_id, avatars.data) : null };
  });
  $effect(() => {
    const next = seams;
    if (opened && next) reviewSeams.show(next);
  });
  $effect(() => () => { reviewSeams.show(null); });
  let wasCovered = false;
  $effect.pre(() => {
    const isCovered = Boolean(artifact.shown);
    untrack(() => {
      if (wasCovered && !isCovered) coverEpoch += 1;
      if (!wasCovered && isCovered) {
        layerOpening += 1;
        partsBeforeFile = new Set(cardParts.map(({ id }) => id));
      }
      wasCovered = isCovered;
    });
  });

  // A part that arrives behind an open file gets no controls in the bar of the file.
  let partsBeforeFile = $state.raw<ReadonlySet<string>>(new Set());
  const barPart = $derived.by<CardPart | null>(() => {
    if (!artifact.shown) return null;
    const parts = cardParts.filter(({ id }) => partsBeforeFile.has(id));
    return (artifact.origin ? parts.find(({ origin }) => origin === artifact.origin) : parts[0]) ?? null;
  });
  /** Where the answers in an open page go. */
  const answersTo = $derived.by(() => {
    const sender = barPart?.message?.item ?? barPart?.ask;
    if (sender) return { kind: sender.owner_kind, id: sender.owner_kind === "chief" ? "chief" : sender.owner_id };
    if (!barPart?.proposal) return artifact.origin === "proposal" ? "" : null;
    const { ticket_id, proposal_id } = barPart.proposal;
    const ticket = proposalReads[0]?.data;
    const proposal = ticket && !isBrokenTicket(ticket) ? ticket.pending_proposal : null;
    return proposal?.proposal_id === proposal_id ? proposalAnswers(ticket_id, proposal) : "";
  });

  // Keys pressed on the page act on the top part, or on the part whose controls a file's bar shows.
  const keysDecideProposal = $derived(Boolean((artifact.shown ? barPart : topPart)?.proposal));

  function passShortcutAvailable(action: ReviewPassAction | null): boolean {
    return opened && (showFinal || currentItem !== null) && !landing && !artifact.shown && action !== null && !action.disabled && !keysHeld();
  }

  // A live update can replace the card, or its proposal, while the User has the Reviewer popover
  // open or a note typed. The next key was meant for the old one, so the keys wait until the
  // User presses in the new card or moves the focus there.
  let replacedUnderUser = false;
  const keyTarget = $derived(topPart?.id ?? viewKey);
  /** What the keys act on now. Null after the User's own act, which takes the card away. */
  let keysOn: string | null = null;
  $effect.pre(() => {
    const target = keyTarget;
    void currentItem;
    untrack(() => {
      const scope = decisionScope();
      const box = scope ? pageBox(scope) : null;
      if (showFinal) replacedUnderUser = false;
      else if (keysOn !== null && keysOn !== target && (reviewerOpen() || (box instanceof HTMLTextAreaElement && box.value.trim()))) replacedUnderUser = true;
      keysOn = target;
    });
  });
  function reviewerOpen(): boolean {
    return Boolean(screenElement?.querySelector('[data-reviewer-heading][aria-expanded="true"]'));
  }
  /** While the Reviewer popover is open, no key acts on the page, wherever the focus is. */
  function keysHeld(): boolean {
    return replacedUnderUser || reviewerOpen();
  }

  // Review's keys (lib/keyboard/layer.svelte.ts): ⌘↩ approves (or sends a reply), ⇧⌘↩ sends it
  // back, S skips and O opens the Ticket. The ⌘ keys work from inside the note.
  function decisionScope(): Element | null | undefined {
    return artifact.shown && artifact.revealed && layerElement
      ? layerElement
      : screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
  }
  /** The decision a key means. From the page, it is the card's own: Approve, or a message's
   *  Send. From a note or a reply, it is the decision of the card that box belongs to. From any
   *  other text box (a title being renamed, an ask's own words), the key is the box's. */
  function decisionButton(kind: "approve" | "sendBack", from: Element | null): HTMLButtonElement | null {
    const item = currentItem;
    // A box that has the focus was not replaced.
    if (showFinal || landing || !item || (isPageBox(from) ? reviewerOpen() : keysHeld())) return null;
    const scope = decisionScope();
    if (!scope) return null;
    let button: HTMLButtonElement | null;
    if (isPageBox(from)) {
      const card = from!.closest("[data-review-card]");
      if (!card || !scope.contains(card)) return null;
      button = card.querySelector<HTMLButtonElement>(kind === "sendBack" ? "[data-send-back]" : "[data-accept], [data-review-send]");
    } else if (isTextBox(from)) {
      return null;
    } else {
      const top = artifact.shown ? scope : scope.querySelector("[data-deck-part]:not([data-deck-leaving])") ?? scope;
      button = top.querySelector<HTMLButtonElement>(kind === "sendBack" ? "[data-send-back]" : "[data-accept], [data-review-send]");
    }
    // While the stage picker is open, the keys are its own.
    if (scope.querySelector('[data-accept][aria-expanded="true"]')) return null;
    // The full-width viewer hides its decisions. A key must not activate a hidden button.
    if (artifact.shown && !button?.getClientRects().length) return null;
    return button && !button.disabled ? button : null;
  }

  // After a decision, focus stays where the owner decided from. Decided from the note, the next
  // card's note takes the caret. Focus moved anywhere but the note and the stage picker, or a
  // press outside the picker, means the page.
  let noteFollows = false;
  function decideWithKey(kind: "approve" | "sendBack", from: Element | null): void {
    const button = decisionButton(kind, from);
    if (!button) return;
    noteFollows = isPageBox(from);
    button.click();
  }
  $effect(() => {
    const view = viewKey;
    if (!noteFollows || view === 'none') return;
    if (view === FINAL_VIEW) { noteFollows = false; return; }
    const until = performance.now() + NOTE_FOLLOW_WAIT_MS;
    let frame = 0;
    const look = (): void => {
      const card = screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
      const box = card ? pageBox(card) : null;
      if (box) { noteFollows = false; box.focus({ preventScroll: true }); return; }
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    const forgetNote = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && decisionScope()?.contains(target)) replacedUnderUser = false;
      if (event.type === "focusin" && isPageBox(target)) return;
      if (!target?.closest("[data-ceiling-picker-panel]")) noteFollows = false;
    };
    window.addEventListener("pointerdown", forgetNote, true);
    window.addEventListener("focusin", forgetNote, true);
    const stops = [
      registerShortcut({ id: "reviewNew", available: () => passShortcutAvailable(reviewNew), run: () => reviewNew?.run() }),
      registerShortcut({ id: "reviewSkipped", available: () => passShortcutAvailable(reviewSkipped), run: () => reviewSkipped?.run() }),
      registerShortcut({
        id: "approve",
        available: (from) => decisionButton("approve", from) !== null,
        label: () => keysDecideProposal ? approvalWords(approvalEnds).action : "Send reply",
        detail: () => currentItem?.review_item_type === "ticket" ? currentItem.title : "",
        run: (from) => decideWithKey("approve", from),
      }),
      registerShortcut({ id: "sendBack", available: (from) => decisionButton("sendBack", from) !== null, run: (from) => decideWithKey("sendBack", from) }),
      registerShortcut({
        id: "skip",
        available: () => !showFinal && !landing && currentItem !== null && !keysHeld(),
        run: () => { noteFollows = false; if (currentItem) skip(currentItem); },
      }),
      registerShortcut({
        id: "openTicket",
        available: () => !showFinal && !landing && currentItem !== null && !keysHeld(),
        run: () => { if (currentItem) openTicket(currentItem); },
      }),
    ];
    return () => {
      window.removeEventListener("pointerdown", forgetNote, true);
      window.removeEventListener("focusin", forgetNote, true);
      for (const stop of stops) stop();
    };
  });
</script>

{#snippet keyHints(hints: [ShortcutId, string][])}
  <div class="review-keys">{#each hints as [id, words], index (id)}{#if index > 0}&emsp;{/if}{#each shortcutCaps(id) as cap (cap)}<kbd>{cap}</kbd>{/each}{words} {/each}</div>
{/snippet}

{#snippet messageKeys()}{@render keyHints([["approve", "send"], ["skip", "skip"], ["openTicket", "open"]])}{/snippet}

{#snippet askKeys()}{@render keyHints([["skip", "skip"], ["openTicket", "open"]])}{/snippet}

{#snippet proposalKeys(field: string)}
  {@render keyHints([["approve", approvalWords(approvalEnds).action.toLowerCase()], ...(is_brief_field(field) ? [] : [["sendBack", "send back"] as [ShortcutId, string]]), ["skip", "skip"], ["openTicket", "open task"]])}
{/snippet}

{#snippet partKeys(part: CardPart)}
  {#if part.proposal}{@render proposalKeys(part.proposal.field)}{:else if part.message}{@render messageKeys()}{:else}{@render askKeys()}{/if}
{/snippet}

{#snippet proposalCard(proposal: import("../lib/types").NavigationReviewProposalItem, composerOnly: boolean)}
  {@const identity = reviewProposalIdentity(proposal)}
  {#key identity}
    <ReviewProposalCard identity={proposal} embedded {composerOnly} ticketId={proposal.ticket_id} field={proposal.field}
      title={proposal.title} onResolved={(waits) => proposalResolved(identity, waits)} />
  {/key}
{/snippet}

{#snippet messageCard(id: string, { item, run, replyReadsThrough }: NonNullable<CardPart["message"]>, embedded: boolean, replyOnly: boolean)}
  <ReviewMessageCard {item} partId={id} {run} {replyReadsThrough} {embedded} {replyOnly} keptFrom={run.after === 0 ? keptHere?.from[item.conversation_id] : undefined}
    onShown={(through, first) => { if (heldRuns) heldRuns = runShown(heldRuns, item.conversation_id, run.after, through, first); }}
    onResolved={(serverHas) => messageResolved(id, item.conversation_id, run.after, serverHas)} onBusy={partBusyChanged}/>
{/snippet}

<!-- The card's own controls, under an artifact opened from it. -->
{#snippet reviewBar()}
  {#if barPart?.message}
    {#key barPart.id}{@render messageCard(barPart.id, barPart.message, true, true)}{/key}
  {:else if barPart?.proposal}
    {@render proposalCard(barPart.proposal, true)}
  {/if}
{/snippet}

<svelte:window onkeydown={artifact.closeOnEscape} />

{#each proposals as proposal (reviewProposalIdentity(proposal))}
  <ReviewProposalRead ticketId={proposal.ticket_id} />
{/each}

<div class="review-root" data-review-root bind:this={rootElement} onscrollcapture={cardScrolled}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <section class="review-pages" data-screen="review" inert={Boolean(artifact.shown && artifact.revealed) || landing} bind:this={screenElement} onclick={artifact.claimPress}>
      <ResourceState shape="block" layout="fill" loading={!opened} hasData={opened} loadingText="Loading review...">
        {#if opened}
        <ReviewDeck {deck} view={viewKey} final={showFinal}>
          {#snippet character()}
            {#if showFinal}<ReviewFinalSquare avatars={avatars.data} {finalPage} />
            {:else if currentCard}<ReviewCount left={waitingCards.length} view={seams} />{/if}
          {/snippet}
          {#key coverEpoch}
          {#if showFinal}
            <ReviewFinalState bind:element={finalPage} summary={finalSummary} pending={reviewQueueQuery.isPending} {runningWorkerCount} {returnError} {reviewNew} {reviewSkipped} {cards}
              onOpenCard={(key) => { const card = cardsByKey.get(key); if (card && !passActionDisabled) showCard(card); }} onReviewStaff={(staff) => { if (!passActionDisabled) void startPass({ staff }); }} bind:messageBusy={finalMessageBusy} />
          {:else if currentItem}
            {#if currentItem.review_item_type === "message"}
              {@const message = currentItem}
              {#key itemKey(message)}
                <ReviewMessagesCard item={message} onSkip={()=>skip(message)} busy={messageBusy}>
                  {#each cardParts as part (part.slot)}
                    {#if part.message}<div data-deck-part out:deckPartOut={{ deck }}>{@render messageCard(part.id, part.message, false, false)}</div>{/if}
                  {/each}
                  {@render messageKeys()}
                </ReviewMessagesCard>
              {/key}
            {:else if currentItem.review_item_type === "ask"}
              {@const ask = currentItem}
              {#key itemKey(ask)}
                <ReviewAskCard item={ask} onSkip={()=>skip(ask)} onResolved={()=>askResolved(ask)}
                  onBusy={partBusyChanged} footer={askKeys}/>
              {/key}
            {:else}
              {@const ticket = currentItem}
              {#key ticket.ticket_id}
                <ReviewTicketCard item={ticket} onSkip={()=>skip(ticket)} busy={messageBusy}>
                  {#each cardParts as part (part.slot)}
                    <div data-deck-part out:deckPartOut={{ deck }}>
                      {#if part.ask}
                        {@const ask = part.ask}
                        <ReviewAskCard item={ask} embedded onSkip={()=>skip(ticket)} onResolved={()=>askResolved(ask)} onBusy={partBusyChanged}/>
                      {:else if part.proposal}
                        {@render proposalCard(part.proposal, false)}
                      {:else if part.message}
                        {@render messageCard(part.id, part.message, true, false)}
                      {/if}
                      {#if topPart && part.id === keysBelow && part !== cardParts.at(-1)}{@render partKeys(topPart)}{/if}
                    </div>
                  {/each}
                  {#if topPart && cardParts.at(-1)?.id === keysBelow}{@render partKeys(topPart)}{/if}
                </ReviewTicketCard>
              {/key}
            {/if}
          {/if}
          {/key}
        </ReviewDeck>
        {/if}
      </ResourceState>
  </section>
  {#key layerOpening}
  {#if artifact.shown && currentItem && !showFinal}
    <!-- Global, because the key around it makes it new at each opening. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="review-layer" data-review-artifact data-deck-layer bind:this={layerElement}
      in:deckLayerIn|global={{ deck }} out:deckLayerOut={{ deck }} onclick={artifact.claimPress}>
      <ArtifactPreview target={artifact.shown} reloadSignal={artifact.reloadSignal} bind:element={artifact.element}
        history={artifact.history} onRefresh={artifact.refresh} onClose={() => void artifact.close()} bar={reviewBar} {answersTo}
        revealed={artifact.revealed} onReveal={artifact.reveal} />
    </div>
  {/if}
  {/key}
</div>

<style>
  .review-root { position:relative; isolation:isolate; flex:1; min-height:0; display:flex; flex-direction:column; }
  /* The pages of the deck. What moves past the edges is cut, and nothing can scroll it into view. */
  .review-pages { position:absolute; inset:0; overflow:clip; }
  .review-pages > :global(.resource) { height:100%; }
  .review-layer { position:absolute; inset:0; z-index:1; }
  .review-layer:has(> :global([data-artifact-waiting])) { pointer-events:none; }
</style>
