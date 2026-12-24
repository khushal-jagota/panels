import { get } from "svelte/store";
import type { OwnerMessage } from "../conversation/wire";
import type { ReviewMessageItem } from "../navigation/contracts";
import { listenForUserScroll } from "../workspaceRailInteraction";
import { decisionIdentity, decisions, identityOf } from "./decision";
import type { WebReviewCard } from "./queue";
import type { ReviewShown } from "./shown";

/** Where the owner left Review. It lasts as long as the window. */
export type ReviewPlace = {
  shown: ReviewShown;
  /** The card on screen, or null on the summary. */
  card: WebReviewCard | null;
  /** What each message part of the card showed, by conversation. */
  messages: Readonly<Record<string, OwnerMessage[]>>;
  scroll: number;
  pass: "new" | "skipped";
  passKeys: ReadonlySet<string>;
  skippedInVisit: Record<string, boolean>;
};

/** The messages of a card that were only read on their own page. The queue no longer holds them,
 *  and the card keeps them until the owner skips, replies or marks them read. */
export type KeptMessages = { card: WebReviewCard; messages: ReviewPlace["messages"] };

let left: ReviewPlace | null = null;
const read = new Set<string>();
const answered = new Set<string>();

export function leaveReview(place: ReviewPlace, kept: KeptMessages | null): void {
  left = place;
  read.clear();
  answered.clear();
  for (const conversation of Object.keys(kept?.messages ?? {})) read.add(conversation);
}

export function readOnItsPage(conversationId: string): void { read.add(conversationId); }
/** The owner replied, or answered or declined a question. */
export function answeredOnItsPage(conversationId: string): void { answered.add(conversationId); }

function messagesOf({ item }: WebReviewCard): ReviewMessageItem[] {
  return item.review_item_type === "message" ? [item] : item.review_item_type === "ticket" ? item.messages : [];
}

/** What the owner did with each part of the card on another page. */
function partsOf(card: WebReviewCard): { finished: boolean; read: boolean }[] {
  const { item } = card;
  const parts = messagesOf(card).map(({ conversation_id }) => ({ finished: answered.has(conversation_id), read: read.has(conversation_id) }));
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
  if (!left) return null;
  const { card, messages } = left;
  if (!card) return { place: left, kept: null };
  const parts = partsOf(card);
  if (parts.some(({ finished }) => finished)) {
    // The queue can still hold the finished card for a moment.
    const shown: ReviewShown = parts.every((part) => part.finished || part.read) ? { kind: "choosing", leaving: card.key } : left.shown;
    return { place: { ...left, shown }, kept: null };
  }
  const kept = Object.fromEntries(Object.entries(messages).filter(([conversation, shown]) => read.has(conversation) && shown.length > 0));
  return { place: left, kept: Object.keys(kept).length ? { card, messages: kept } : null };
}

/** Whether the copy of Review shows the card that Review opens on. */
export function reviewCopyStands(): boolean {
  return !left?.card || !partsOf(left.card).some(({ finished }) => finished);
}

/** The queue's cards, with the kept messages on their card. A part that the queue holds is the queue's. */
export function withKeptMessages(cards: WebReviewCard[], kept: KeptMessages | null): WebReviewCard[] {
  if (!kept) return cards;
  const { card } = kept;
  const messages = messagesOf(card).filter(({ conversation_id }) => conversation_id in kept.messages);
  const held = cards.find(({ key }) => key === card.key);
  if (!held) {
    const item = card.item.review_item_type === "ticket" ? { ...card.item, proposal: null, ask: null, messages } : card.item;
    return messages.length ? [{ ...card, item }, ...cards] : cards;
  }
  if (held.item.review_item_type !== "ticket") return cards;
  const waiting = held.item.messages;
  const missing = messages.filter(({ conversation_id }) => !waiting.some((message) => message.conversation_id === conversation_id));
  const item = { ...held.item, messages: [...missing, ...waiting] };
  return missing.length ? cards.map((each) => (each === held ? { ...held, item } : each)) : cards;
}

export function withoutMessages(kept: KeptMessages | null, conversationId: string): KeptMessages | null {
  if (!kept || !(conversationId in kept.messages)) return kept;
  const messages = Object.fromEntries(Object.entries(kept.messages).filter(([conversation]) => conversation !== conversationId));
  return Object.keys(messages).length ? { ...kept, messages } : null;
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
