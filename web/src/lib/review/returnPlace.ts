import { get, writable, type Readable } from "svelte/store";
import type { ReviewMessageItem } from "../navigation/contracts";
import { listenForUserScroll } from "../workspaceRailInteraction";
import { finishParts, partsOnPage, type PagePart, type ReviewPage } from "./arrivals";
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

/** The messages of a page that were only read on their own page. The queue no longer holds them, and
 *  the page keeps them until the owner skips, replies or marks them read. */
export type KeptMessages = { card: WebReviewCard; messages: readonly ReviewMessageItem[] };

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
  for (const { conversation_id } of kept?.messages ?? []) read.add(conversation_id);
}

export function readOnItsPage(conversationId: string): void { read.add(conversationId); }
/** The owner sent a message. A question or a permission that waits there still waits. */
export function repliedOnItsPage(conversationId: string): void { replied.add(conversationId); }
/** The owner answered or declined a question or a permission. */
export function answeredOnItsPage(requestId: string): void { answered.add(requestId); }

/** Whether the owner finished this part on another page. */
function finishedElsewhere({ message, ask, proposal }: PagePart): boolean {
  if (message) return replied.has(message.conversation_id);
  if (ask) return answered.has(ask.request_id);
  if (!proposal) return false;
  const identity = decisionIdentity(proposal.ticket_id, proposal.proposal_id);
  return get(decisions.accepted).has(identity) || get(decisions.waiting).some((saved) => identityOf(saved) === identity);
}

export function returnToReview(): { place: ReviewPlace; kept: KeptMessages | null } | null {
  const left = get(place);
  if (!left) return null;
  const { card, page } = left;
  if (!card || !page) return { place: left, kept: null };
  const groups = page.groups.map((group) => group.filter((part) => !finishedElsewhere(part))).filter((group) => group.length);
  // The queue can still hold the finished card for a moment.
  if (groups.flat().every(({ ended }) => ended)) return { place: { ...left, shown: { kind: "choosing", leaving: card.key } }, kept: null };
  const messages = groups.flat().flatMap(({ message, ended }) => message && !ended && read.has(message.conversation_id) ? [message] : []);
  // A decision can come back, so the queue says whether its proposal still waits.
  const finished = partsOnPage(page).filter((part) => !part.proposal && finishedElsewhere(part)).map(({ id }) => id);
  return { place: { ...left, page: finishParts({ ...page, groups }, finished) }, kept: messages.length ? { card, messages } : null };
}

/** Whether the copy of Review shows the card that Review opens on. */
export function reviewCopyStands(): boolean {
  return !partsOnPage(get(place)?.page ?? null).some(finishedElsewhere);
}

/** The queue's cards, with the kept messages on their page. */
export function withKeptMessages(cards: WebReviewCard[], kept: KeptMessages | null): WebReviewCard[] {
  if (!kept || kept.card.item.review_item_type === "claims") return cards;
  const { card: { item, ...card }, messages } = kept;
  const held = cards.find(({ key }) => key === card.key);
  if (!held || held.item.review_item_type === "claims") return [{ ...card, item: { ...item, parts: [...messages] } }, ...cards];
  const page = held.item;
  const missing = messages.filter(({ id }) => !page.parts.some((part) => part.id === id));
  if (!missing.length) return cards;
  const withThem = { ...held, item: { ...page, parts: [...missing, ...page.parts] } };
  return cards.map((each) => (each === held ? withThem : each));
}

export function withoutMessages(kept: KeptMessages | null, gone: (message: ReviewMessageItem) => boolean): KeptMessages | null {
  const messages = kept?.messages.filter((message) => !gone(message)) ?? [];
  return !kept || messages.length === kept.messages.length ? kept : messages.length ? { ...kept, messages } : null;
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
