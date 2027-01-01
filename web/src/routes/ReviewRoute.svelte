<script lang="ts">
  import { replaceAddress, visit } from "../lib/pageMove/visit";
  import { onDestroy, tick, untrack, setContext } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { is_brief_field } from "../../../server/shared/workflow";
  import { createQueries } from "@tanstack/svelte-query";
  import { createQuery } from "../lib/createQuery";
  import type { ViewerTarget } from "../lib/filePreview";
  import { offerLeftDrag } from "../lib/phone/leftDrag";
  import { keepLayer, phonePlace } from "../lib/pageMove/travel.svelte";
  import { createArtifactOnThePage } from "../lib/pageMove/artifactOnThePage.svelte";
  import { proposalAnswers } from "../lib/htmlAnswersKept.svelte";
  import { leaveFile } from "../lib/pageMove/steps";
  import { card_of_text } from "../../../server/tickets/logic/proposal_parts/contracts";
  import { prepareNextPictures } from "../lib/review/nextPictures";
  import { forgetPreviews } from "../lib/chatMediaPreview";
  import { openPage } from "../lib/proposalCard/openPages.svelte";
  import ArtifactPreview from "../components/ArtifactPreview.svelte";
  import { navigationWorkingAgentCount, reviewProposalDetailMatches, reviewProposalIdentity } from "../lib/navigation/presentation";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { reviewAddress, workspaceAddress } from "../lib/workspaceAddress";
  import type { NavigationReviewItem as ReviewItem } from "../lib/types";
  import ResourceState from "../components/ResourceState.svelte";
  import ReviewTicketCard from "../components/ReviewTicketCard.svelte";
  import ReviewProposalCard from "../components/ReviewProposalCard.svelte";
  import ReviewMessageCard from "../components/ReviewMessageCard.svelte";
  import ReviewPersonCard from "../components/ReviewPersonCard.svelte";
  import ReviewClaimsCard from "../components/ReviewClaimsCard.svelte";
  import ReviewWorkingTextCard from "../components/ReviewWorkingTextCard.svelte";
  import ReviewAskCard from "../components/ReviewAskCard.svelte";
  import ReviewFinalState from "../components/ReviewFinalState.svelte";
  import ReviewProposalRead from "../components/ReviewProposalRead.svelte";
  import ReviewDeck from "../components/ReviewDeck.svelte";
  import ReviewCount from "../components/ReviewCount.svelte";
  import ReviewFinalSquare from "../components/ReviewFinalSquare.svelte";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { reviewSeams, type ReviewSeamView } from "../lib/stage/seams";
  import { Deck, DECK_CONTEXT, FINAL_VIEW, deckLayerIn, deckLayerOut, deckPartOut, partSlots, swipeCard } from "../lib/review/deckMotion";
  import { waitingPart, revealWork } from "../lib/review/work";
  import { fetchJson } from "../lib/api";
  import { cardsOnPage, finishParts, messagesOf, partsOnPage, positionsOnPage, readsThrough, withNews, withPositions, type PagePart, type ReviewPage } from "../lib/review/arrivals";
  import { gatherLateDrafts } from "../lib/review/lateDrafts";
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { reviewItemHref } from "../lib/review/itemHref";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../lib/review/return";
  import { heldByQueue, itemKey, projectWebReviewQueue, skipShownByQueue, messageFinished, skipOfShown, type WebReviewCard } from "../lib/review/queue";
  import { decisionIdentity, decisions, isDecidedHere, returnedDecisions } from "../lib/review/decision";
  import { moveNote } from "../lib/review/proposalState";
  import { takenHere } from "../lib/review/ownActs";
  import { leavingManagers } from "../lib/managers/archive.svelte";
  import { skipClaims, skipWorkingText } from "../lib/memory/memory";
  import { shownReadError } from "../lib/connectionSign";
  import { installedOnPhone } from "../lib/phone/isInstalled";
  import { reviewSkips, skipCard } from "../lib/review/skipStore.svelte";
  import { messagesRead, readMarks } from "../lib/review/readMarks.svelte";
  import { cardReads } from "../lib/review/prepare";
  import { reviewOutbox } from "../lib/review/outbox.svelte";
  import { queries } from "../lib/queryCatalogue";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import type { PendingTicketProposal, TicketDetail } from "../lib/types";
  import type { WorkspaceTicket } from "../lib/ticketWorkspace/contracts";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import { buildLifecycle, finalApprovalFor } from "../lib/lifecycle";
  import { approvalWords } from "../../../server/tickets/logic/status_presentation";
  import { queryClient } from "../lib/queryClient";
  import { revisionCheckGoing } from "../lib/resourceVersions/refresh";
  import { retryLiveSocket } from "../lib/liveSocket";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, reviewPlaceFacts, reviewPlaceOwner, type ReviewPassAction } from "../lib/review/pass";
  import { chooseShown, reconcileShown, sameShown, type ReviewShown } from "../lib/review/shown";
  import { placeReview, showReviewPart } from "../lib/pageMove/arrival";
  import { leaveReview, returnToReview, sayWaitingCards, withKeptMessages, withoutMessages, type KeptMessages, type ReviewPass } from "../lib/review/returnPlace";
  import { staffOf } from "../lib/reviewPage/facts";
  import type { ReviewSummary } from "../lib/navigation/contracts";
  import { registerShortcut } from "../lib/keyboard/layer.svelte";
  import { isTextBox } from "../lib/keyboard/shortcuts";
  import { enterSidebar } from "../lib/keyboard/sidebar";
  import HandHints from "../components/keyboard/HandHints.svelte";
  import { isPageBox, pageBox, pressDecision } from "../lib/keyboard/pageBox";
  import { newOnPage, stopMissedPresses, tooEarly } from "../lib/review/pressAim";

  let { selection, file = null, request = null, onTicket }: {
    selection: number;
    /** The open file in the address, and the card that it opened from. */
    file?: { card: string; openFile: ViewerTarget } | null;
    /** Show this Ticket's card, for a decision that came back. */
    request?: { ticketId: string; at: number } | null;
    /** The Ticket whose card is on screen. */
    onTicket?: (id: string | null) => void;
  } = $props();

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
  const keptReads = createQueries(() => {
    const first = new Map<string, number>();
    for (const { conversation_id, sequence } of kept?.messages ?? []) first.set(conversation_id, Math.min(sequence, first.get(conversation_id) ?? sequence));
    return { queries: [...first].map(([conversationId, from]) => queries.unansweredMessages(conversationId, from)) };
  });
  // A reply on another device finishes a kept message, and so does the end of its Ticket. The queue cannot tell.
  const keptOpen = $derived(keptReads.reduce((rest, { data }) => data ? withoutMessages(rest, ({ conversation_id, sequence }) => conversation_id === data.conversationId && !data.messages.some((each) => each.sequence === sequence)) : rest, kept));
  const keptHere = $derived(keptOpen && shown.kind === 'card' && shown.key === keptOpen.card.key ? keptOpen : null);

  // Cards skipped in this pass. They stay hidden until the next pass starts.
  let skippedInVisit = $state<Record<string, boolean>>(back?.place.skippedInVisit ?? {});
  // Which pass this is, and the cards it holds if it is not over the new ones. The set stays as it was when the pass began.
  let pass = $state.raw<ReviewPass>(back?.place.pass ?? 'new');
  let passKeys = $state<ReadonlySet<string>>(back?.place.passKeys ?? new Set());

  // The parts that a reply or an answer keeps busy.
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
      readMarks.settle(skipScope, (mark) => !held.messages.get(mark.conversationId)?.some((sequence) => messageFinished(sequence, mark)));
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
  // The app on a phone shows its saved queue while the server is away. The line at the top says so.
  const readFailed = $derived(reviewQueueQuery.isError && !(installedOnPhone() && shownReadError(reviewQueueQuery.error, reviewQueueQuery.data !== undefined) === null));
  // A cached queue keeps the open card and file in place, but cannot confirm the counts after a failed read.
  const queueAvailable = $derived(projected.available);
  const finalSummary = $derived<ReviewSummary | null>(readFailed ? null : projected.summary);

  // The deck: the one thing on screen moves out and the next moves in. See lib/review/deckMotion.
  const deck = new Deck();
  setContext(DECK_CONTEXT, deck);
  let finalPage = $state<HTMLElement | null>(null);
  let layerElement = $state<HTMLElement | null>(null);
  let coverEpoch = $state(0);
  let layerOpening = $state(0);

  /** Not part of this pass: skipped in this visit, or in the wrong pass. */
  /** The cards that → left behind, so that ← finds them, and the ones that ← brought back. */
  let trail: string[] = [];
  let trailLength = $state(0);
  /** The cards that ← came from, so that → leads back over the same way. */
  let ahead: string[] = [];
  let broughtBack = $state<Record<string, boolean>>({});
  function hidden(card: WebReviewCard): boolean {
    if (skippedInVisit[card.key]) return true;
    if (broughtBack[card.key]) return false;
    return pass === 'new' ? card.skipped : !passKeys.has(card.key);
  }
  function cardsOf(next: ReviewPass, all: readonly WebReviewCard[]): WebReviewCard[] {
    return all.filter((card) => typeof next === 'object' ? staffOf(card) === next.staff : card.skipped === (next === 'skipped'));
  }

  const proposalIn = (item: ReviewItem | null | undefined) =>
    item?.review_item_type === 'page' ? item.parts.find((part) => part.review_item_type === 'proposal') : undefined;

  function holdsProposal(item: ReviewItem, ticket: WorkspaceTicket | undefined): boolean {
    const proposal = proposalIn(item);
    return Boolean(proposal && ticket && !isBrokenTicket(ticket) && reviewProposalDetailMatches(proposal, ticket));
  }

  function readAhead(item: ReviewItem): Promise<unknown> {
    const { proposals, messages, questions, workingText, claims } = cardReads(item);
    return Promise.allSettled([
      ...proposals.filter(({ queryKey }) => !holdsProposal(item, queryClient.getQueryData(queryKey)?.body)).map((read) => queryClient.fetchQuery(read)),
      ...messages.map((read) => queryClient.fetchQuery(read)),
      ...questions.map((read) => queryClient.fetchQuery(read)),
      ...workingText.map((read) => queryClient.fetchQuery(read)),
      ...claims.map((read) => queryClient.fetchQuery(read)),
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
  let visibleSince = $state<number | null>(document.hidden ? null : Date.now());
  // An open file covers the page. Its own end starts the next visit.
  function visibilityChanged(): void {
    if (!heldFile) visibleSince = document.hidden ? null : Date.now();
  }
  const returned = back?.place.page ?? null;
  let heldPage = $state.raw<ReviewPage | null>(returned);
  // The queue and the server hold only the newest version, so the text of each version stays here.
  let proposalTexts = $state.raw<Readonly<Record<string, TicketDetail>>>(back?.place.proposalTexts ?? {});
  /** Parts that the owner answered or closed here. */
  const partsActedOn = new SvelteSet<string>();
  /** The messages that their cards showed. */
  const messagesShown = new SvelteSet<string>();
  function actedOn({ id, ask, proposal, message, single }: PagePart): boolean {
    if (partsActedOn.has(id) || single) return true;
    if (proposal) return isDecidedHere(decisionIdentity(proposal.ticket_id, proposal.proposal_id)) || takenHere(`proposal:${proposal.ticket_id}`) || takenHere(`ticket:${proposal.ticket_id}`);
    // Finished on another device before it showed here again.
    if (message && kept?.messages.some((each) => each.id === id) && !keptOpen?.messages.some((each) => each.id === id) && !messagesShown.has(id)) return true;
    const { owner_kind, owner_id } = (ask ?? message)!;
    return takenHere(`${owner_kind}:${owner_id}`) || (owner_kind === 'manager' && leavingManagers.has(owner_id));
  }
  function pageOf(at: ReviewShown): ReviewPage | null {
    if (at.kind !== 'card') return null;
    const before = heldPage?.card.key === at.key ? heldPage : null;
    const opened = before && before !== returned ? before.visibleSince : null;
    const since = visibleSince === null ? null : Math.max(opened ?? Date.now(), visibleSince);
    // What ended while the owner was on another page is not on the way back.
    return withNews(before, queueAvailable ? cardsByKey.get(at.key) ?? null : undefined, before === returned ? () => true : actedOn,
      ({ id, proposal }) => !proposal || id in proposalTexts, since, reviewQueueQuery.data?.readStartedAt);
  }
  // The next card comes in the same step. A step with no card would put an empty page on the deck.
  // Under a file the card stays until the file goes (see afterTheFile).
  const now = $derived.by<{ shown: ReviewShown; page: ReviewPage | null; finished: boolean }>(() => {
    const page = pageOf(shown);
    const finished = shown.kind === 'card' && !page && queueLoaded;
    if (heldFile) return { shown, page: page ?? heldPage, finished };
    if (!queueLoaded) return { shown, page, finished };
    const next = reconcileShown(shown, choiceQueue(), () => page !== null);
    return { shown: next, page: next === shown ? page : pageOf(next), finished };
  });
  const shownNow = $derived(now.shown);
  const currentPage = $derived(now.page);
  const currentCard = $derived(currentPage?.card ?? null);
  const currentItem = $derived<ReviewItem | null>(currentCard?.item ?? null);
  const visitKey = $derived(currentPage?.card.key);
  const visitStart = $derived(currentPage?.visibleSince);
  $effect.pre(() => {
    const key = visitKey, start = visitStart;
    if (!key || start == null) return;
    const owner = untrack(() => currentItem);
    if (!owner || owner.review_item_type !== "page") return;
    const controller = new AbortController();
    const { signal } = controller;
    // Start before paint. A late answer belongs only to this visible visit.
    const path = `/api/review/message-positions/${owner.owner_kind}/${encodeURIComponent(owner.owner_id)}`;
    void fetchJson<Record<string, number>>(path, { signal, cache: "no-store" })
      .catch(() => positionsOnPage(heldPage))
      .then(positions => {
        if (!signal.aborted && heldPage?.card.key === key && heldPage.visibleSince === start) {
          heldPage = withPositions(heldPage, positions);
        }
      });
    return () => controller.abort();
  });
  const showFinal = $derived(queueLoaded && shownNow.kind === 'end');
  $effect.pre(() => {
    const { shown: next, page } = now;
    if (!queueLoaded || heldFile && !page) return;
    untrack(() => {
      if (!sameShown(shown, next)) shown = next;
      heldPage = page;
    });
  });

  const numberParts = partSlots();
  // The queue can drop a part before the owner's own answer comes back.
  const cardGroups = $derived(cardsOnPage(currentPage));
  const cardParts = $derived(numberParts(cardGroups.flat().map((card) => ({ ...card, ended: card.ended && !busyParts[card.id] }))));
  type CardPart = (typeof cardParts)[number];
  const topPart = $derived(cardParts.at(0));
  /** The messages of a box that closes still stand on the page, in the one box. */
  const joins = (card: CardPart) => messagesOf(card).some((message) => partsOnPage(currentPage).some(({ id }) => id === message.id));
  /** The newest version of the proposal. An older one above it leads here. */
  const newestProposal = $derived(cardParts.findLast(({ proposal, ended }) => proposal && !ended));
  const messageBusy = $derived(cardParts.some(({ id }) => busyParts[id]));

  function proposalShown(id: string, detail: TicketDetail): void {
    if (proposalTexts[id] !== detail) proposalTexts = { ...proposalTexts, [id]: detail };
  }
  const proposalOf = (id: string): PendingTicketProposal | null => proposalTexts[id]?.pending_proposal ?? null;

  // The words and files under an old version move to the new one when the old one goes.
  let oldVersions: { ticketId: string; from: string; to: string }[] = [];
  function moveOldNotes(gone: typeof oldVersions): void {
    for (const { ticketId, from, to } of gone) {
      const old = proposalOf(from), next = proposalOf(to);
      if (old && next && !isDecidedHere(decisionIdentity(ticketId, next.proposal_id))) moveNote(ticketId, old, next);
    }
  }
  $effect(() => {
    const newest = newestProposal;
    const old = newest ? cardParts.flatMap(({ id, proposal, ended }) => proposal && ended ? [{ ticketId: proposal.ticket_id, from: id, to: newest.id }] : []) : [];
    const ids = new Set(cardParts.map(({ id }) => id));
    untrack(() => {
      moveOldNotes(oldVersions.filter(({ from }) => !ids.has(from)));
      oldVersions = old;
      const texts = Object.entries(proposalTexts);
      if (texts.some(([id]) => !ids.has(id))) proposalTexts = Object.fromEntries(texts.filter(([id]) => ids.has(id)));
    });
  });

  // The own reply box of a message goes with its card. What it still holds moves to the owner's draft.
  let lateBoxes = new Map<string, { owner: SendOwner; live: number[] }>();
  $effect(() => {
    if (!currentItem && !showFinal) return;
    const boxes: typeof lateBoxes = new Map();
    for (const { late, parts } of cardParts) {
      const message = parts[0]!.message;
      if (!message) continue;
      const { conversation_id, owner_kind, owner_id, sequence } = message;
      const box = boxes.get(conversation_id) ?? { owner: { kind: owner_kind, id: owner_kind === 'chief' ? 'chief' : owner_id }, live: [] };
      if (late) box.live.push(sequence);
      boxes.set(conversation_id, box);
    }
    const before = lateBoxes;
    lateBoxes = boxes;
    for (const [conversation, { owner }] of before) if (!boxes.has(conversation)) void gatherLateDrafts(owner, []).catch(() => undefined);
    for (const [conversation, { owner, live }] of boxes)
      if (before.get(conversation)?.live.join() !== live.join()) void gatherLateDrafts(owner, live).catch(() => undefined);
  });
  // The key hints stand below the parts that arrived with the top part.
  const keysBelow = $derived(cardGroups[0]?.at(-1)?.id);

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

  const waitingCards = $derived(cards.filter((card) => !hidden(card)));
  const pagesLeft = $derived(waitingCards.length + (currentCard?.skipped && pass === 'new' ? 1 : 0));
  // The same oldest eligible card that chooseShown will select. Keep the proposal
  // observed across the handoff so its revision stays live and mount reuses the read.
  const nextItem = $derived.by(() => {
    if (!currentCard) return;
    const next = chooseShown(choiceQueue(), currentCard.key);
    return next.kind === 'card' ? cardsByKey.get(next.key)?.item : undefined;
  });
  // The cards after it are read too, so the User can decide on through a drop.
  const proposals = $derived([...new Map([currentItem, nextItem, ...(currentCard ? waitingCards.slice(0, READ_AHEAD).map((card) => card.item) : [])].flatMap(item =>
    { const proposal = proposalIn(item); return proposal ? [[reviewProposalIdentity(proposal), proposal] as const] : []; })).values()]);
  // The shown proposal's workflow says whether its approval ends the Ticket. The card reads the same answer.
  const proposalReads = createQueries(() => ({ queries: proposals.map((proposal) => queries.workspaceTicket(proposal.ticket_id)) }));
  const nextProposal = $derived.by(() => {
    const next = proposalIn(nextItem);
    if (!next || !nextItem) return;
    const ticket = proposalReads[proposals.indexOf(next)]?.data;
    if (ticket && !isBrokenTicket(ticket) && reviewProposalDetailMatches(next, ticket))
      return ticket.pending_proposal;
  });
  $effect(() => {
    if (screenElement && nextProposal && !artifact.shown && !showFinal)
      return prepareNextPictures(screenElement, nextProposal.card ?? card_of_text(nextProposal.body));
  });
  onDestroy(forgetPreviews);
  const textReadFailed = $derived(!showFinal && proposalIn(currentItem) !== undefined && shownReadError(proposalReads[0]?.error, true) !== null);
  // A card that another device skipped stays on screen.
  const outOfDate = $derived(!reviewQueueQuery.isPending &&
    (readFailed || !queueAvailable || textReadFailed || answerLate || (!showFinal && pass === 'new' && currentCard?.skipped === true && !broughtBack[currentCard.key])));
  const approvalEnds = $derived.by(() => {
    if (!proposalIn(currentItem)) return false;
    const ticket = proposalReads[0]?.data;
    if (!ticket || isBrokenTicket(ticket)) return false;
    return finalApprovalFor(buildLifecycle(ticket.workflow), ticket.stage);
  });
  createQueries(() => ({ queries: nextItem ? cardReads(nextItem).messages : [] }));
  createQueries(() => ({ queries: nextItem ? cardReads(nextItem).questions : [] }));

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
    if (shown.kind !== 'card' || shown.key !== leaving) return;
    while (ahead.length) {
      const key = ahead.pop()!, card = cardsByKey.get(key);
      if (card && key !== leaving && !hidden(card)) { shown = { kind: 'card', key }; return; }
    }
    shown = chooseShown(choiceQueue(), leaving);
  }

  async function readQueue() {
    const result = await reviewQueueQuery.refetch();
    if (result.error) throw result.error;
    // The queue read has its own connection. The check that still waits is on a dead socket.
    if (answerLate && $revisionCheckGoing) retryLiveSocket();
    return result.data;
  }

  /** Refresh keeps the current page, including work skipped on another device. */
  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      if (!showFinal && textReadFailed) await proposalReads[0]?.refetch();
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
      ahead = [];
      const first = chooseShown({ waiting, keyOf: (card) => card.key, lastWindow: true }, null);
      // Every later card is read while the card before it shows. The first one is read here, so
      // it too arrives with what it shows and does not grow while it fades in.
      const firstItem = first.kind === 'card' ? waiting.find((card) => card.key === first.key)?.item : undefined;
      if (firstItem) await readAhead(firstItem);
      if (selection !== selectedAt) return;
      heldPage = null;
      shown = first;
    } catch (error) {
      if (selection === selectedAt) returnError = error;
    } finally {
      returning = false;
    }
  }

  // A decision, reply or Skip made under a file. If it finished the card, the file goes under the
  // next one. If not, the file goes away at once.
  function afterTheFile(apply: () => void, exit: 'under' | 'drop'): void {
    if (heldFile) {
      deck.layerExit = exit;
      // The card behind the file must not show.
      if (exit === 'under') screenElement?.querySelector<HTMLElement>("[data-deck-item]:not([data-deck-leaving])")?.style.setProperty("visibility", "hidden");
      artifact.close(false);
    }
    apply();
  }

  /** Whether the owner saw this part. One that came in behind an open file is not seen. */
  function partSeen(id: string): boolean {
    const part = partsOnPage(currentPage).find((each) => each.id === id);
    return Boolean(part && (!part.message || messagesShown.has(id)) && (!artifact.shown || partsBeforeFile.has(id)));
  }

  function skip(item: ReviewItem): void {
    if (messageBusy) return;
    const key = itemKey(item);
    const card = cardsByKey.get(key);
    // Taken at the press: closing a file mounts the card again, and it reads its messages anew.
    const target = card?.skipTarget ? skipOfShown(card.skipTarget, partSeen) : null;
    afterTheFile(() => {
      if (skipScope !== null && target) skipCard(skipScope, target);
      // If this fails, the card stays new.
      if (item.review_item_type === 'working_text') void skipWorkingText(item.text).catch(() => undefined);
      if (item.review_item_type === 'claims') void skipClaims(item.newest).catch(() => undefined);
      trail = [...trail.filter((each) => each !== key), key];
      trailLength = trail.length;
      skippedInVisit = { ...skippedInVisit, [key]: true };
      chooseNext(key);
    }, 'under');
  }

  $effect(() => offerLeftDrag(() => {
    const item = currentItem, card = screenElement?.querySelector<HTMLElement>("[data-deck-item]:not([data-deck-leaving])");
    return card && item && !showFinal && !messageBusy ? swipeCard(card, deck, () => skip(item)) : null;
  }));

  /** Bring a card back that → left behind. */
  function bringBack(key: string): void {
    trail = trail.filter((each) => each !== key);
    trailLength = trail.length;
    broughtBack = { ...broughtBack, [key]: true };
    skippedInVisit = Object.fromEntries(Object.entries(skippedInVisit).filter(([each]) => each !== key));
    afterTheFile(() => {
      deck.back = true;
      shown = { kind: 'card', key };
      void tick().then(() => { deck.back = false; });
    }, 'under');
  }
  const cardBefore = $derived.by(() => { void trailLength; return trail.findLast((key) => cardsByKey.has(key) && !(shown.kind === 'card' && shown.key === key)); });

  function openTicket(item: ReviewItem): void {
    if (messageBusy) return;
    const href = reviewItemHref(item);
    if (href) visit(href);
  }

  const lastToAct = (...partIds: string[]) => !waitingPart(cardParts, partIds);
  const drafting = new SvelteSet<string>();

  // Only a removal moves the reader. A new arrival or an end on another device stays still.
  let previous: ReviewPage | null = null;
  $effect(() => {
    const page = currentPage;
    const before = previous;
    previous = page;
    if (!page || page.card.key !== before?.card.key || heldFile) return;
    const parts = partsOnPage(page);
    if (!partsOnPage(before).some(old => !parts.some(part => part.id === old.id))) return;
    const target = waitingPart(cardParts);
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const part = [...screenElement?.querySelectorAll<HTMLElement>("[data-deck-part]:not([data-deck-leaving])") ?? []]
        .find(node => node.dataset.deckPart === target.id);
      if (part) revealWork(part);
    });
    return () => cancelAnimationFrame(frame);
  });

  /** The owner is done with a part that ended elsewhere. Alone on the page, it makes room for the next card. */
  function leaveEnded(card: CardPart): void {
    const item = currentItem;
    const leaves = lastToAct(card.id);
    afterTheFile(() => {
      for (const { id } of card.parts) partsActedOn.add(id);
      if (item && leaves) chooseNext(itemKey(item));
    }, leaves ? 'under' : 'drop');
  }

  /** What the only button of an ended part says. */
  const leaveLabel = (partId: string) => lastToAct(partId) ? "Next card" : "Close";

  function goToNewVersion(): void {
    const newest = newestProposal;
    if (!newest) return;
    afterTheFile(() => {
      for (const { id, proposal, ended } of cardParts) if (proposal && ended) partsActedOn.add(id);
      if (screenElement) void showReviewPart(screenElement, newest.id);
    }, 'drop');
  }

  function messagesResolved(messages: readonly NonNullable<PagePart["message"]>[], serverHas: boolean): void {
    const item = currentItem;
    const ids = messages.map(({ id }) => id);
    const done = cardParts.filter(({ parts }) => parts.every(({ id, message, ended }) => message && (ended || ids.includes(id))) && parts.some(({ id }) => ids.includes(id)));
    const leaves = lastToAct(...done.map(({ id }) => id));
    // What ended before in the same box goes with it.
    const together = done.flatMap(({ parts }) => parts.map(({ id }) => id));
    afterTheFile(() => {
      if (heldPage) heldPage = finishParts(heldPage, [...ids, ...together]);
      const byConversation = new Map<string, number[]>();
      for (const { conversation_id, sequence } of messages) byConversation.set(conversation_id, [...(byConversation.get(conversation_id) ?? []), sequence]);
      if (skipScope !== null)
        for (const [conversation, sequences] of byConversation) readMarks[serverHas ? "accept" : "add"](skipScope, conversation, messagesRead(conversation, sequences));
      kept = withoutMessages(kept, ({ id }) => ids.includes(id));
      if (item && leaves) chooseNext(itemKey(item));
      busyParts = { ...busyParts, ...Object.fromEntries(done.map(({ id }) => [id, false])) };
      void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  /** The messages that wait on the page and that the owner saw. */
  const unreadShown = $derived(partsOnPage(currentPage).flatMap(({ message, ended }) => message && !ended && messagesShown.has(message.id) ? [message] : []));
  const unreadCards = $derived(cardParts.filter(({ parts }) => parts.some(({ id }) => unreadShown.some((message) => message.id === id))));
  const pageMenu = $derived<PageMenuEntry[]>(unreadCards.length < 2 ? []
    : [{ id: "mark-all-read", label: "Mark all read", disabled: messageBusy || unreadCards.some(({ id }) => drafting.has(id)), run: () => messagesResolved(unreadShown, false) }]);

  function askResolved(partId: string): void {
    const item = currentItem;
    const leaves = lastToAct(partId);
    afterTheFile(() => {
      if (item && leaves) chooseNext(itemKey(item));
      busyParts = { ...busyParts, [partId]: false };
      void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  function partBusyChanged(busy: boolean, part: string): void {
    if (Boolean(busyParts[part]) !== busy) busyParts = { ...busyParts, [part]: busy };
  }

  function proposalResolved(partId: string, waits: boolean): void {
    const item = currentItem;
    const leaves = cardParts.some(({ id }) => id === partId) && lastToAct(partId);
    afterTheFile(() => {
      if (item && leaves) chooseNext(itemKey(item));
      if (!waits) void reviewQueueQuery.refetch();
    }, leaves ? 'under' : 'drop');
  }

  function hold(next: ViewerTarget | null): void {
    // The page comes back into view, so what arrived behind the file was waiting.
    if (heldFile && !next && visibleSince !== null) visibleSince = Date.now();
    heldFile = next;
  }
  // Each file is a step of the window's history. The step names its card, because Back and Forward can come
  // to it from another card, or after the card was finished.
  const fileAddress = $derived(file && reviewAddress(file.card, file.openFile));
  let wasPhone = false;
  $effect(() => {
    const address = fileAddress;
    if (phonePlace.on) { wasPhone = true; return; }
    if (address && !queueLoaded) return;
    untrack(() => {
      // A phone holds the file without an address, so the window that got wider takes over what is open.
      const grew = wasPhone;
      wasPhone = false;
      if (grew && !address && heldFile && currentItem) { replaceAddress(reviewAddress(itemKey(currentItem), heldFile)); return; }
      if (grew && address && !heldFile) { leaveFile("#/review", false); return; }
      if (!address || !file) { if (heldFile) hold(null); return; }
      // The card on the screen can be finished elsewhere, and its files still open.
      if (currentCard?.key !== file.card) {
        const card = cardsByKey.get(file.card);
        if (!card) { leaveFile("#/review", false); return; }
        showCard(card);
      }
      hold(file.openFile);
    });
  });
  $effect(() => sayWaitingCards(cardsByKey));
  const artifact = createArtifactOnThePage({
    shown: () => heldFile,
    keep: (next, moves) => {
      if (phonePlace.on) hold(next);
      else if (next) { if (currentItem) visit(reviewAddress(itemKey(currentItem), next)); }
      else {
        // A decision brings the next card in now, and the address follows.
        if (!moves) hold(null);
        leaveFile("#/review", moves);
      }
    },
    conversationState: () => "rest",
    setConversation: () => undefined,
    root: () => screenElement,
  });
  keepLayer("file", () => heldFile !== null, (open) => { if (!open) artifact.close(); });
  // The owner's own act finished the card under its file, such as a decision that waits.
  $effect(() => {
    if (!heldFile || !now.finished) return;
    untrack(() => afterTheFile(() => {}, 'under'));
  });
  let artifactCardKey: string | null = null, artifactFile: ViewerTarget | null = null;
  $effect(() => {
    const key = !showFinal && currentItem ? itemKey(currentItem) : null;
    const file = heldFile;
    untrack(() => {
      if (file && file === artifactFile && key !== artifactCardKey) artifact.close(false);
      artifactCardKey = key;
      artifactFile = file;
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
      if (!card) { visit(workspaceAddress({ kind: 'ticket', id: ticketId })); return; }
      showCard(card);
    });
  });
  $effect(() => { onTicket?.(!showFinal && currentItem?.review_item_type === 'page' && currentItem.owner_kind === 'ticket' ? currentItem.owner_id : null); });
  $effect(() => () => onTicket?.(null));

  const viewKey = $derived(showFinal ? FINAL_VIEW : currentItem ? itemKey(currentItem) : 'none');
  $effect.pre(() => { void viewKey; untrack(() => { partsActedOn.clear(); messagesShown.clear(); }); });
  let opened = $state(false);
  $effect.pre(() => { if (viewKey !== 'none') opened = true; });
  let viewSince = 0;
  $effect.pre(() => { void viewKey; viewSince = performance.now(); });
  // A decided part leaves its place to the next one, as a card does.
  const topPartId = $derived(topPart?.id);
  $effect.pre(() => { void viewKey; void topPartId; newOnPage(); });
  $effect(() => stopMissedPresses((target) => Boolean(decisionScope()?.contains(target)
    || screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])")?.contains(target)
    || target.closest("[data-review-top-decisions]"))));

  let rootElement = $state<HTMLElement | null>(null);
  let cardScroll = 0;
  let lastView: string | null = null;
  let readScroll: (() => number) | null = null;
  let scrollUnderFile = 0;
  $effect(() => {
    // A card that comes back from under a file is a new one.
    void coverEpoch;
    if (viewKey === 'none') return;
    const top = lastView === null && viewKey === back?.place.card?.key ? back.place.scroll : lastView === viewKey ? scrollUnderFile : 0;
    lastView = viewKey;
    cardScroll = 0;
    const position = placeReview(rootElement!, top);
    readScroll = position.read;
    // The shortcut can leave before the browser delivers the last scroll event.
    const save = () => { cardScroll = position.read(); };
    window.addEventListener("page-leave", save);
    return () => {
      window.removeEventListener("page-leave", save);
      position.stop?.();
    };
  });
  onDestroy(() => {
    moveOldNotes(oldVersions);
    leaveReview({ shown: shownNow, card: currentCard, scroll: cardScroll, pass, passKeys, skippedInVisit, page: currentPage, proposalTexts }, keptHere);
  });

  // Character (DESIGN.md): the count of cards left, top right; the seams show what is on screen
  // (lib/stage/seams.ts decides their colour, crossfade and pulse); the final page has a cut-out
  // square.
  const avatars = createQuery(() => queries.avatars());
  const seams = $derived.by<ReviewSeamView>(() => {
    if (viewKey === "none") return null;
    if (showFinal) return { final: finalSummary?.new ? "new" : "quiet" };
    return { card: viewKey, colour: currentCard ? seamColourOf(currentCard.manager_id, avatars.data) : null };
  });
  $effect(() => {
    const next = seams;
    if (opened && next) reviewSeams.show(next);
  });
  $effect(() => () => { reviewSeams.show(null); });
  let wasCovered = false;
  /** The file viewer shows a page of the card itself. A new card would lose it. */
  let hasPageOfCard = false;
  $effect.pre(() => {
    const isCovered = Boolean(artifact.shown);
    untrack(() => {
      if (wasCovered && !isCovered && (!hasPageOfCard || deck.layerExit === "under")) {
        scrollUnderFile = readScroll?.() ?? 0;
        coverEpoch += 1;
      }
      if (!wasCovered && isCovered) {
        layerOpening += 1;
        hasPageOfCard = openPage(artifact.shown!) !== undefined;
        partsBeforeFile = new Set(partsOnPage(currentPage).map(({ id }) => id));
      }
      wasCovered = isCovered;
    });
  });

  // A part that arrives behind an open file gets no controls in the bar of the file.
  let partsBeforeFile = $state.raw<ReadonlySet<string>>(new Set());
  const barPart = $derived.by<CardPart | null>(() => {
    if (!artifact.shown) return null;
    const cards = cardParts.flatMap((card) => {
      const parts = card.parts.filter(({ id }) => partsBeforeFile.has(id));
      return parts.length ? [{ ...card, parts }] : [];
    });
    return (artifact.origin ? cards.find(({ parts }) => parts.some(({ origin }) => origin === artifact.origin)) : cards[0]) ?? null;
  });
  /** The message that the file opened from. */
  const barMessage = $derived(barPart && (barPart.parts.find(({ origin }) => origin === artifact.origin) ?? barPart.parts[0]!).message);
  /** Where the answers in an open page go. */
  const answersTo = $derived.by(() => {
    const sender = barMessage ?? barPart?.ask;
    if (sender) return { kind: sender.owner_kind, id: sender.owner_kind === "chief" ? "chief" : sender.owner_id };
    if (!barPart?.proposal) return artifact.origin === "proposal" ? "" : null;
    const { ticket_id } = barPart.proposal;
    const proposal = proposalOf(barPart.id);
    return proposal && !barPart.ended ? proposalAnswers(ticket_id, proposal) : "";
  });

  // Keys pressed on the page act on the top part, or on the part whose controls a file's bar shows.
  const keysDecideProposal = $derived(Boolean((artifact.shown ? barPart : topPart)?.proposal));

  function passShortcutAvailable(action: ReviewPassAction | null): boolean {
    return opened && (showFinal || currentItem !== null) && !artifact.shown && action !== null && !action.disabled && !keysHeld();
  }

  function reviewerOpen(): boolean {
    return Boolean(screenElement?.querySelector('[data-reviewer-heading][aria-expanded="true"]'));
  }
  // A proposal that ends elsewhere takes its open Reviewer popover away. The next key was meant for
  // the popover, so the keys wait until the User presses in the card or moves the focus there.
  let popoverTaken = false;
  let popoverPart: string | undefined;
  $effect.pre(() => {
    const newest = newestProposal?.id;
    const before = cardParts.find(({ id }) => id === popoverPart);
    if (showFinal) popoverTaken = false;
    else if (before?.ended && newest !== popoverPart && reviewerOpen()) popoverTaken = true;
    popoverPart = newest;
  });
  /** While the Reviewer popover is open, no key acts on the page, wherever the focus is. */
  function keysHeld(): boolean {
    return popoverTaken || reviewerOpen();
  }

  // Review's keys (lib/keyboard/layer.svelte.ts): Enter shows the choice and Enter again does it. ⌘↩ approves,
  // sends a reply or marks a message read, and ⇧⌘↩ sends it back. The ⌘ keys work from inside the note.
  function decisionScope(): Element | null | undefined {
    return artifact.shown && artifact.revealed && layerElement
      ? layerElement
      : screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
  }
  /** The decision a key means. From the page, it is the card's own: Approve, or a message's
   *  Send. From a note or a reply, it is the decision of the card that box belongs to. From any
   *  other text box (a title being renamed, an ask's own words), the key is the box's. */
  function decisionButton(kind: "approve" | "sendBack", from: Element | null): HTMLButtonElement | null {
    if (showFinal || !currentItem || keysHeld()) return null;
    const scope = decisionScope();
    if (!scope) return null;
    let button: HTMLButtonElement | null;
    let part: Element;
    if (isPageBox(from)) {
      const card = from!.closest("[data-review-card]");
      if (!card || !scope.contains(card)) return null;
      part = card;
      button = card.querySelector<HTMLButtonElement>(kind === "sendBack" ? "[data-send-back]" : "[data-accept], [data-review-send]");
    } else if (isTextBox(from)) {
      return null;
    } else {
      const top = artifact.shown ? scope : scope.querySelector("[data-deck-part]:not([data-deck-leaving])") ?? scope;
      part = top;
      button = top.querySelector<HTMLButtonElement>(kind === "sendBack" ? "[data-send-back]" : "[data-accept], [data-review-send]");
    }
    // A message without a reply is read.
    if (kind === "approve" && (!button || button.matches("[data-review-send]") && button.disabled))
      button = part.querySelector<HTMLButtonElement>("[data-review-mark-read]") ?? button;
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
    if (!button || tooEarly()) return;
    const fromNote = isPageBox(from);
    if (pressDecision(button)) noteFollows = fromNote;
  }
  $effect(() => {
    const view = viewKey;
    if (!noteFollows || view === 'none') return;
    if (view === FINAL_VIEW) { noteFollows = false; return; }
    const screen = screenElement;
    if (!screen) return;
    const watch = new MutationObserver(focusNote);
    function focusNote() {
      const card = screen?.querySelector("[data-deck-item]:not([data-deck-leaving])");
      const box = card ? pageBox(card) : null;
      if (box && noteFollows) { noteFollows = false; box.focus({ preventScroll: true }); }
      if (!noteFollows) watch.disconnect();
    }
    watch.observe(screen, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-deck-leaving"] });
    focusNote();
    return () => watch.disconnect();
  });

  $effect(() => {
    const forgetNote = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && decisionScope()?.contains(target)) popoverTaken = false;
      if (event.type === "focusin" && isPageBox(target)) return;
      if (!target?.closest("[data-ceiling-picker-panel]")) noteFollows = false;
    };
    window.addEventListener("pointerdown", forgetNote, true);
    window.addEventListener("focusin", forgetNote, true);
    const stops = [
      registerShortcut({
        id: "go",
        available: () => !keysHeld(),
        run: (from) => {
          // A press that was meant for the card before must not decide this one.
          if (performance.now() - viewSince < 350) return;
          if (showFinal) { const start = reviewNew ?? reviewSkipped; if (start && passShortcutAvailable(start)) start.run(); return; }
          // Enter never decides at once. It shows the choice first. Words that wait to be sent come before Mark read.
          const first = decisionButton("approve", from);
          if (first?.getClientRects().length && !first.matches("[data-review-send]")) first.focus({ preventScroll: true });
          else pageBox()?.focus({ preventScroll: true });
        },
      }),
      registerShortcut({ id: "box", available: () => !keysHeld() && pageBox() !== null, run: () => pageBox()?.focus({ preventScroll: true }) }),
      registerShortcut({ id: "previous", available: () => !messageBusy && !keysHeld(), run: () => { noteFollows = false; if (!cardBefore) { enterSidebar(); return; } if (shown.kind === 'card') ahead.push(shown.key); bringBack(cardBefore); } }),
      registerShortcut({ id: "reviewNew", available: () => passShortcutAvailable(reviewNew), run: () => reviewNew?.run() }),
      registerShortcut({ id: "reviewSkipped", available: () => passShortcutAvailable(reviewSkipped), run: () => reviewSkipped?.run() }),
      registerShortcut({ id: "approve", available: (from) => decisionButton("approve", from) !== null,
        label: () => keysDecideProposal ? approvalWords(approvalEnds).action : decisionButton("approve", null)?.matches("[data-review-send]") ? "Send reply" : "Mark read",
        detail: () => currentItem?.review_item_type === "page" && currentItem.owner_kind === "ticket" ? currentItem.title : "",
        target: (from) => decisionButton("approve", from), run: (from) => decideWithKey("approve", from) }),
      registerShortcut({ id: "sendBack", available: (from) => decisionButton("sendBack", from) !== null, target: (from) => decisionButton("sendBack", from), run: (from) => decideWithKey("sendBack", from) }),
      registerShortcut({
        id: "skip",
        available: () => !showFinal && currentItem !== null && !keysHeld(),
        run: () => { if (tooEarly()) return; noteFollows = false; if (currentItem) skip(currentItem); },
      }),
      registerShortcut({
        id: "openTicket",
        available: () => !showFinal && currentItem?.review_item_type === 'page' && !keysHeld(),
        run: () => { if (currentItem && !tooEarly()) openTicket(currentItem); },
      }),
    ];
    return () => {
      window.removeEventListener("pointerdown", forgetNote, true);
      window.removeEventListener("focusin", forgetNote, true);
      for (const stop of stops) stop();
    };
  });
</script>

{#snippet messageKeys()}<HandHints kind="message" canGoBack={cardBefore !== undefined} />{/snippet}
{#snippet memoryKeys()}<HandHints kind="other" canGoBack={cardBefore !== undefined} />{/snippet}
{#snippet askKeys()}<HandHints kind="other" canGoBack={cardBefore !== undefined} />{/snippet}
{#snippet proposalKeys(field: string)}{#if field}<HandHints kind="proposal" canGoBack={cardBefore !== undefined} />{/if}{/snippet}

{#snippet partKeys(part: CardPart)}
  {#if part.ended}{@render askKeys()}{:else if part.proposal}{@render proposalKeys(part.proposal.field)}{:else if messagesOf(part).length}{@render messageKeys()}{:else}{@render askKeys()}{/if}
{/snippet}

{#snippet proposalCard(card: CardPart, proposal: import("../lib/types").NavigationReviewProposalItem, composerOnly: boolean)}
  {@const { id, ended } = card}
  {#key id}
    <ReviewProposalCard identity={proposal} embedded {composerOnly} ticketId={proposal.ticket_id} field={proposal.field}
      title={proposal.title} text={proposalTexts[id]} onText={(detail) => proposalShown(id, detail)}
      newVersion={!ended && cardParts.some((part) => part.proposal && part.ended)}
      ended={!ended ? undefined : newestProposal ? { newVersion: true, label: "Go to the new version", leave: goToNewVersion }
        : { newVersion: false, label: leaveLabel(id), leave: () => leaveEnded(card) }}
      onResolved={(waits) => proposalResolved(id, waits)} />
  {/key}
{/snippet}

{#snippet askCard(card: CardPart, ask: NonNullable<CardPart["ask"]>)}
  <ReviewAskCard item={ask} onResolved={()=>askResolved(card.id)} onBusy={partBusyChanged}
    onAnswered={()=>{ partsActedOn.add(card.id); }} ended={card.ended ? { label: leaveLabel(card.id), leave: () => leaveEnded(card) } : undefined}/>
{/snippet}

{#snippet messageCard(card: CardPart, embedded: boolean, replyOnly: boolean)}
  {@const { id, late, ended, parts } = card}
  {@const kept = messagesOf(card).filter((message) => keptHere?.messages.some((each) => each.id === message.id)).map(({ sequence }) => sequence)}
  <ReviewMessageCard cardId={id} {parts} {late} ended={ended ? { label: leaveLabel(id), leave: () => leaveEnded(card) } : undefined} {embedded} {replyOnly}
    readsThrough={(sequences) => readsThrough(currentPage, parts[0]!.message!.conversation_id, sequences)} keptFrom={kept.length ? Math.min(...kept) : undefined}
    onShown={(shownIds) => { for (const each of shownIds) messagesShown.add(each); }}
    onDraft={active => active ? drafting.add(id) : drafting.delete(id)}
    onResolved={messagesResolved} onBusy={partBusyChanged}/>
{/snippet}

<!-- The card's own controls, under an artifact opened from it. -->
{#snippet reviewBar()}
  {#if barPart && barMessage}
    {#key barPart.id}{@render messageCard(barPart, true, true)}{/key}
  {:else if barPart?.proposal}
    {@render proposalCard(barPart, barPart.proposal, true)}
  {/if}
{/snippet}

<svelte:document onvisibilitychange={visibilityChanged} />
<svelte:window onkeydown={artifact.closeOnEscape} />

{#each proposals as proposal (reviewProposalIdentity(proposal))}
  <ReviewProposalRead ticketId={proposal.ticket_id} />
{/each}

<div class="review-root" data-review-root bind:this={rootElement}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <section class="review-pages" data-screen="review" inert={Boolean(artifact.shown && artifact.revealed && !openPage(artifact.shown))} bind:this={screenElement} onclick={artifact.claimPress}>
      <ResourceState shape="block" layout="fill" loading={!opened} hasData={opened} loadingText="Loading review...">
        {#if opened}
        <ReviewDeck {deck} view={viewKey} final={showFinal}>
          {#snippet character()}
            {#if showFinal}<ReviewFinalSquare avatars={avatars.data} {finalPage} />
            {:else if currentCard}<ReviewCount left={pagesLeft} view={seams} />{/if}
          {/snippet}
          {#key coverEpoch}
          {#if showFinal}
            <ReviewFinalState bind:element={finalPage} summary={finalSummary} pending={reviewQueueQuery.isPending} {runningWorkerCount} {returnError} {reviewNew} {reviewSkipped} {cards}
              onOpenCard={(key) => { const card = cardsByKey.get(key); if (card && !passActionDisabled) showCard(card); }} onReviewStaff={(staff) => { if (!passActionDisabled) void startPass({ staff }); }} bind:messageBusy={finalMessageBusy} />
          {:else if currentItem}
            {#if currentItem.review_item_type === "page" && currentItem.owner_kind !== "ticket"}
              {@const person = currentItem}
              {#key itemKey(person)}
                <ReviewPersonCard item={person} onSkip={()=>skip(person)} busy={messageBusy} part={topPart?.id} menu={pageMenu}>
                  {#each cardParts as part (part.slot)}
                    <div data-deck-part={part.id} out:deckPartOut={{ deck, joins: () => joins(part) }}>
                      {#if part.ask}
                        {@render askCard(part, part.ask)}
                      {:else if !part.single}
                        {@render messageCard(part, false, false)}
                      {/if}
                    </div>
                  {/each}
                  {#if topPart}{@render partKeys(topPart)}{/if}
                </ReviewPersonCard>
              {/key}
            {:else if currentItem.review_item_type === "working_text"}
              {@const words = currentItem}
              <ReviewWorkingTextCard item={words} onSkip={()=>skip(words)} onDone={()=>chooseNext(itemKey(words))} footer={memoryKeys}/>
            {:else if currentItem.review_item_type === "claims"}
              {@const claims = currentItem}
              <ReviewClaimsCard item={claims} onSkip={()=>skip(claims)} onDone={()=>chooseNext(itemKey(claims))} footer={memoryKeys}/>
            {:else}
              {@const ticket = currentItem}
              {#key ticket.owner_id}
                <ReviewTicketCard item={ticket} onSkip={()=>skip(ticket)} busy={messageBusy} part={topPart?.id} menu={pageMenu}>
                  {#each cardParts as part (part.slot)}
                    <div data-deck-part={part.id} out:deckPartOut={{ deck, joins: () => joins(part) }}>
                      {#if part.ask}
                        {@render askCard(part, part.ask)}
                      {:else if part.proposal}
                        {@render proposalCard(part, part.proposal, false)}
                      {:else if !part.single}
                        {@render messageCard(part, true, false)}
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
        history={artifact.history} onRefresh={artifact.refresh} onClose={artifact.close} bar={reviewBar} {answersTo}
        answersMessage={barMessage ? { conversationId: barMessage.conversation_id, sequence: barMessage.sequence } : undefined}
        revealed={artifact.revealed} onReveal={artifact.reveal} />
    </div>
  {/if}
  {/key}
</div>

<style>
  .review-root { position:relative; isolation:isolate; flex:1; min-height:0; display:flex; flex-direction:column; }
  /* The pages of the deck. What moves past the edges is cut, and nothing can scroll it into view. */
  @media (max-width:720px) { .review-pages :global(.review-keys) { display:none; } }
  .review-pages { position:absolute; inset:0; overflow:clip; }
  .review-pages > :global(.resource) { height:100%; }
  /* A leaving card holds no room, so the card below it takes its place. */
  .review-pages :global([data-deck-part]:not([data-deck-leaving]) ~ [data-deck-part]) { margin-top:var(--space-4); }
  .review-layer { position:absolute; inset:0; z-index:1; }
  .review-layer:has(> :global([data-artifact-waiting])) { pointer-events:none; }
</style>
