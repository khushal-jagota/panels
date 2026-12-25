import { get, writable, type Readable } from "svelte/store";
import type { ReviewMessageItem } from "../navigation/contracts";
import { listenForUserScroll } from "../workspaceRailInteraction";
import type { ReviewPage } from "./arrivals";
import { decisionIdentity, decisions, identityOf } from "./decision";
import type { TicketDetail } from "../types";
import type { WebReviewCard } from "./queue";
import type { ReviewShown } from "./shown";

/** All new cards, the skipped ones, or the cards of one agent: a Manager, or "chief". */
export type ReviewPass = "new" | "skipped" | { readonly staff: string };

/** Where the owner left Review. It lasts as long as the window. */
export type ReviewPlace = {
  shown: ReviewShown;
  /** The card on screen, or null on the summary. */
  card: WebReviewCard | null;
  scroll: number;
  pass: ReviewPass;
  passKeys: ReadonlySet<string>;
  skippedInVisit: Record<string, boolean>;
  page: ReviewPage | null;
  proposalTexts: Readonly<Record<string, TicketDetail>>;
};

/** The messages of a card that were only read on their own page, from the first one that it showed.
 *  The queue no longer holds them, and the card keeps them until the owner skips, replies or marks
 *  them read. */
export type KeptMessages = { card: WebReviewCard; from: Readonly<Record<string, number>> };

const place = writable<ReviewPlace | null>(null);
export const reviewPlaceLeft: Readable<ReviewPlace | null> = place;
const read = new Set<string>();
const replied = new Set<string>();
const answered = new Set<string>();

export function leaveReview(left: ReviewPlace, kept: KeptMessages | null): void {
  place.set(left);
  read.clear();
  replied.clear();
  answered.clear();
  for (const conversation of Object.keys(kept?.from ?? {})) read.add(conversation);
}

export function readOnItsPage(conversationId: string): void { read.add(conversationId); }
/** The owner sent a message. A question or a permission that waits there still waits. */
export function repliedOnItsPage(conversationId: string): void { replied.add(conversationId); }
/** The owner answered or declined a question or a permission. */
export function answeredOnItsPage(conversationId: string): void { answered.add(conversationId); }

function messagesOf({ item }: WebReviewCard): ReviewMessageItem[] {
  return item.review_item_type === "message" ? [item] : item.review_item_type === "ticket" ? item.messages : [];
}

/** What the owner did with each part of the card on another page. */
function partsOf(card: WebReviewCard): { finished: boolean; read: boolean }[] {
  const { item } = card;
  const parts = messagesOf(card).map(({ conversation_id }) => ({ finished: replied.has(conversation_id), read: read.has(conversation_id) }));
  const ask = item.review_item_type === "ask" ? item : item.review_item_type === "ticket" ? item.ask : null;
  if (ask) parts.push({ finished: answered.has(ask.conversation_id), read: false });
  if (item.review_item_type === "ticket" && item.proposal) {
    const identity = decisionIdentity(item.ticket_id, item.proposal.proposal_id);
    const finished = get(decisions.accepted).has(identity) || get(decisions.waiting).some((saved) => identityOf(saved) === identity);
    parts.push({ finished, read: false });
  }
  return parts;
}

export function returnToReview(): { place: ReviewPlace; kept: KeptMessages | null } | null {
  const left = get(place);
  if (!left) return null;
  const { card, page } = left;
  if (!card || !page) return { place: left, kept: null };
  const parts = partsOf(card);
  if (parts.some(({ finished }) => finished)) {
    // The queue can still hold the finished card for a moment.
    const shown: ReviewShown = parts.every((part) => part.finished || part.read) ? { kind: "choosing", leaving: card.key } : left.shown;
    return { place: { ...left, shown }, kept: null };
  }
  const from: Record<string, number> = {};
  const runs = { ...page.runs };
  for (const [conversation, stood] of Object.entries(runs)) {
    const first = stood.find(({ finished }) => !finished)?.first;
    if (!read.has(conversation) || first == null) continue;
    from[conversation] = first;
    // The owner read the conversation, so its messages stand together again.
    runs[conversation] = [{ after: 0, through: null, first, late: false, finished: false, ended: false }];
  }
  if (!Object.keys(from).length) return { place: left, kept: null };
  const groups = page.groups.map((group) => group.filter(({ message }) => !message || !(message.item.conversation_id in from) || message.after === 0));
  return { place: { ...left, page: { ...page, groups, runs } }, kept: { card, from } };
}

/** Whether the copy of Review shows the card that Review opens on. */
export function reviewCopyStands(): boolean {
  const left = get(place);
  return !left?.card || !partsOf(left.card).some(({ finished }) => finished);
}

/** The queue's cards, with the kept messages on their card. A part that the queue holds is the queue's. */
export function withKeptMessages(cards: WebReviewCard[], kept: KeptMessages | null): WebReviewCard[] {
  if (!kept) return cards;
  const { card } = kept;
  const messages = messagesOf(card).filter(({ conversation_id }) => conversation_id in kept.from);
  const held = cards.find(({ key }) => key === card.key);
  if (!held) {
    const item = card.item.review_item_type === "ticket" ? { ...card.item, proposal: null, ask: null, messages } : card.item;
    return messages.length ? [{ ...card, item }, ...cards] : cards;
  }
  if (held.item.review_item_type === "message") {
    const item = { ...held.item, owner_read_through_sequence: 0 };
    return cards.map((each) => (each === held ? { ...held, item } : each));
  }
  if (held.item.review_item_type !== "ticket") return cards;
  // The server has a kept message as read, but it still waits on this card.
  const waiting = held.item.messages.map((message) => message.conversation_id in kept.from ? { ...message, owner_read_through_sequence: 0 } : message);
  const missing = messages.filter(({ conversation_id }) => !waiting.some((message) => message.conversation_id === conversation_id));
  const item = { ...held.item, messages: [...missing, ...waiting] };
  return messages.length ? cards.map((each) => (each === held ? { ...held, item } : each)) : cards;
}

export function withoutMessages(kept: KeptMessages | null, conversationId: string): KeptMessages | null {
  if (!kept || !(conversationId in kept.from)) return kept;
  const from = Object.fromEntries(Object.entries(kept.from).filter(([conversation]) => conversation !== conversationId));
  return Object.keys(from).length ? { ...kept, from } : null;
}

const RETURN_WAIT_MS = 15_000;

/** Scrolls the card to where the owner left it, once it is long enough. It ends when the card has
 *  drawn, or when the owner scrolls or presses. */
export function scrollBackTo(root: HTMLElement, top: number): () => void {
  const start = performance.now();
  let frame = 0, quiet = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    stopListening();
    root.removeEventListener("pointerdown", stop);
  };
  const stopListening = listenForUserScroll(root, (event) => {
    // The swipe that brought Review back can still run on sideways.
    if (event instanceof WheelEvent && Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    stop();
  });
  root.addEventListener("pointerdown", stop);
  const look = () => {
    const scroll = root.querySelector("[data-deck-scroll]");
    quiet = scroll && !scroll.querySelector("[aria-busy='true'], [data-review-loaded='false']") ? quiet + 1 : 0;
    const drawn = quiet >= 2;
    if (scroll) {
      const most = scroll.scrollHeight - scroll.clientHeight;
      if (drawn || most >= top) scroll.scrollTop = Math.min(most, top);
    }
    if (drawn || performance.now() - start > RETURN_WAIT_MS) stop();
    else frame = requestAnimationFrame(look);
  };
  frame = requestAnimationFrame(look);
  return stop;
}
