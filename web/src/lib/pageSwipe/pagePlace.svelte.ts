import type { ConversationState } from "../conversation/conversationState";
import { returnedConversationState } from "../pageMove/travel.svelte";
import type { ViewReaderAnchor } from "../conversation/view/anchorContracts";

/** Where the reader was in a conversation, as the conversation itself says it. */
export type ConversationPlace = { id: string; anchor: ViewReaderAnchor | null };

/** Where the reader left a page: its own scroll position, and its conversation. */
export type PagePlace = {
  scroll: number;
  conversation: { state: ConversationState; place: ConversationPlace | null } | null;
};

/** The page's own scroll area: the one it marks, or the region that holds a page without a mark. */
export function pageScroll(page: HTMLElement): Element | null {
  // Review supplies a position only after it recognizes the saved card.
  if (page.querySelector("[data-review-root]")) return null;
  return page.querySelector("[data-page-scroll]") ?? page.querySelector(".skeleton-region--fill > .skeleton-content");
}

/** Whether a copy hides the live page. Nothing on the page is read until the reader can see it. */
export const pageCover = $state({ up: false });

let returning: PagePlace | null = null;
const conversations = new Set<() => ConversationPlace | null>();

/** The conversation on the page says where it is read. It alone knows: its rows come and go, so
 *  a scroll position read from outside means nothing. The returned function takes it back. */
export function sayConversationPlace(read: () => ConversationPlace | null): () => void {
  conversations.add(read);
  return () => { conversations.delete(read); };
}

/** The conversation's state on a page that the reader comes back to, or null at any other arrival. */
export function returningConversationState(): ConversationState | null {
  return returnedConversationState() ?? returning?.conversation?.state ?? null;
}

/** The line at which this conversation was read, for a conversation that opens in a return. */
export function returningConversationAnchor(id: string): ViewReaderAnchor | null {
  const place = returning?.conversation?.place;
  return place?.id === id ? place.anchor : null;
}

const openConversations = new Set<(state: ConversationState) => void>();
/** A page whose conversation opens and closes lets a return put it back. */
export function offerConversation(set: (state: ConversationState) => void): () => void {
  openConversations.add(set);
  return () => { openConversations.delete(set); };
}
/** Back from a file to the page that it opened from: the page is still there, and only its conversation moved. */
export function returnConversation(place: PagePlace | null): void {
  const state = place?.conversation?.state;
  if (state) for (const set of openConversations) set(state);
}

export function setReturningPlace(place: PagePlace | null): void {
  returning = place;
}

export function placeOf(page: HTMLElement): PagePlace {
  const state = page.querySelector("[data-conversation-dock-state]")?.getAttribute("data-conversation-dock-state");
  return {
    scroll: pageScroll(page)?.scrollTop ?? 0,
    conversation: state === "opened" ? { state, place: [...conversations].map((read) => read()).find(Boolean) ?? null }
      : state === "rest" ? { state, place: null } : null,
  };
}
