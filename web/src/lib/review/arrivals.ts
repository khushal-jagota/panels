import { waitingPart } from "./work";
import type { NavigationReviewProposalItem, ReviewAskItem, ReviewMessageItem, ReviewPart } from "../navigation/contracts";
import { serverTimeAt } from "../serverClock";
import type { WebReviewCard } from "./queue";

type Positions = Readonly<Record<string, number>>;

export interface PagePart {
  /** The queue delivered this message before the opening read returned. */
  pending?: boolean;
  id: string;
  /** Names the part for a file that opens from it. Versions of one proposal share it. */
  origin: string;
  /** It came in while the page was open. */
  late: boolean;
  /** The queue no longer waits for it. It stays, without its own buttons, until the owner acts. */
  ended: boolean;
  ask?: ReviewAskItem;
  proposal?: NavigationReviewProposalItem;
  message?: ReviewMessageItem;
  claims?: true;
}

/** The open card and all that stands on it. */
export interface ReviewPage {
  positions?: Positions;
  /** Start of this visible visit in device milliseconds, or null while hidden. */
  visibleSince: number | null;
  card: WebReviewCard;
  inQueue: boolean;
  /** The parts that came in together are one group. */
  groups: readonly (readonly PagePart[])[];
  /** The parts that the owner finished. The queue can still hold them at the next arrival. */
  finished: ReadonlySet<string>;
}

export const partsOnPage = (page: ReviewPage | null): PagePart[] => page?.groups.flat() ?? [];

/** What stands in one box. */
export interface PageCard extends Omit<PagePart, "origin" | "message"> {
  /** One part, or all waiting messages of a conversation in their order. */
  parts: readonly PagePart[];
}

export const messagesOf = ({ parts }: PageCard): ReviewMessageItem[] => parts.flatMap(({ message }) => message ?? []);

/** The cards of the page, by group. The messages of a conversation that waited when the visit
 *  started share one card, at the place of the first. A message that came in later has its own. */
export function cardsOnPage(page: ReviewPage | null): PageCard[][] {
  const waiting = new Map<string, PagePart[]>();
  for (const part of partsOnPage(page)) {
    if (!part.message || part.late) continue;
    const { conversation_id } = part.message;
    waiting.set(conversation_id, [...(waiting.get(conversation_id) ?? []), part]);
  }
  return (page?.groups ?? []).map((group) => group.flatMap((part): PageCard[] => {
    if (!part.message || part.late) return [{ ...part, parts: [part] }];
    const { conversation_id } = part.message;
    const together = waiting.get(conversation_id);
    if (!together) return [];
    waiting.delete(conversation_id);
    const parts = together.sort((a, b) => a.message!.sequence - b.message!.sequence);
    // A message that joins gets a new element, because its own box closes.
    return [{ id: `together:${parts[0]!.id}`, late: false, ended: parts.every(({ ended }) => ended), parts }];
  })).filter((group) => group.length);
}

function pagePart(part: ReviewPart, late: boolean): PagePart {
  const { id } = part;
  if (part.review_item_type === "proposal") return { id, origin: "proposal", late, ended: false, proposal: part };
  return { id, origin: id, late, ended: false, ...(part.review_item_type === "message" ? { message: part } : { ask: part }) };
}

function arrived(message: ReviewMessageItem, positions: Positions): boolean {
  return message.sequence > (positions[message.conversation_id] ?? 0);
}

function addWaiting(groups: PagePart[][], waiting: PagePart[]): void {
  if (!waiting.length) return;
  const first = groups[0]?.[0];
  if (!first || first.late || first.pending) groups.unshift(waiting);
  else groups[0]!.push(...waiting);
}

/** A slow opening read can arrive after several queue updates. Keep each live batch together. */
export function withPositions(page: ReviewPage, positions: Positions): ReviewPage {
  const waiting: PagePart[] = [];
  if (!page.groups.some(group => group.some(part => part.pending))) return { ...page, positions };
  const groups = page.groups.map(group => group.flatMap(part => {
    if (!part.pending || !part.message) return [part];
    const resolved = { ...part, pending: false, late: arrived(part.message, positions) };
    if (resolved.late) return [resolved];
    waiting.push(resolved);
    return [];
  })).filter(group => group.length);
  addWaiting(groups, waiting);
  return { ...page, positions, groups };
}

/** What the queue waits for on this card, in the order of the queue. */
function waitingParts({ item }: WebReviewCard, visibleSince: number | null, readStartedAt: number | undefined, positions?: Positions): PagePart[] {
  if (item.review_item_type === "claims") return [{ id: "claims", origin: "claims", late: false, ended: false, claims: true }];
  const opened = visibleSince === null ? null : serverTimeAt(visibleSince);
  const second = opened === null ? null : Math.floor(opened / 1000);
  const readWhileOpen = visibleSince !== null && readStartedAt !== undefined && readStartedAt >= visibleSince;
  return item.parts.map((part) => {
    if (second === null || opened === null) return pagePart(part, false);
    if (part.review_item_type === "message") {
      return positions ? pagePart(part, arrived(part, positions)) : { ...pagePart(part, false), pending: true };
    }
    if (part.waiting_since !== second) return pagePart(part, part.waiting_since > second);
    return pagePart(part, readWhileOpen);
  });
}

/** The page after news from the queue: the card, null when the queue no longer holds it, or
 *  undefined when the queue cannot say. The queue adds a part or marks one as ended. Only the owner
 *  takes one away. After that, a page with only ended parts goes too, and this gives null.
 *  A part that ended before it loaded has nothing to read and no button, so it goes by itself. */
export function withNews(
  before: ReviewPage | null, news: WebReviewCard | null | undefined,
  actedOn: (part: PagePart) => boolean, loaded: (part: PagePart) => boolean,
  visibleSince: number | null, readStartedAt?: number,
  /** A reply or a recording still goes on in this box. */
  busy: (part: PagePart) => boolean = () => false,
): ReviewPage | null {
  if (!before && !news) return null;
  const card = news ?? before!.card;
  const inQueue = news === undefined ? before!.inQueue : news !== null;
  const finished = before?.finished ?? new Set<string>();
  const continued = before !== null && visibleSince === before.visibleSince;
  const positions = continued ? before.positions : undefined;
  const same = continued && card === before.card && inQueue === before.inQueue;
  const stood = partsOnPage(before);
  const waiting = new Map((news === undefined ? stood.filter(({ ended }) => !ended) : news ? waitingParts(news, continued ? visibleSince : null, readStartedAt, positions) : [])
    .filter(({ id }) => !finished.has(id)).map((part) => [part.id, part]));
  // The queue can still hold a part for a moment after the owner's act, which is not yet its end.
  const gone = new Set(stood.filter((part) => finished.has(part.id) || (!waiting.has(part.id) && actedOn(part))).map(({ id }) => id));
  const neverLoaded = new Set(stood.filter((part) => !waiting.has(part.id) && !loaded(part)).map(({ id }) => id));
  if (same && !gone.size && !neverLoaded.size) return before;
  const known = new Set(stood.map(({ id }) => id));
  const added = [...waiting.values()].filter(({ id }) => !known.has(id));
  // A box with work in it stays on its own until the next visit.
  const works = (part: PagePart) => part.late && busy(part);
  const groups: PagePart[][] = (continued ? before.groups : [stood.filter((part) => !works(part)), stood.filter(works)]).map((group) =>
    group.filter(({ id }) => !gone.has(id) && !neverLoaded.has(id)).map((part) => {
      const now = waiting.get(part.id);
      const late = continued ? part.late : works(part);
      return { ...(now ?? part), late, pending: continued && part.pending, ended: !now };
    })
  ).filter((group) => group.length > 0);
  addWaiting(groups, added.filter(part => !part.late && !part.pending));
  const arrivals = added.filter(part => part.late || part.pending);
  if (arrivals.length) groups.push(arrivals);
  if (!waitingPart(groups.flat()) && (gone.size > 0 || !groups.length)) return null;
  return { positions, visibleSince, card, inQueue, groups, finished };
}

export function finishParts(page: ReviewPage, ids: readonly string[]): ReviewPage {
  return { ...page, finished: new Set([...page.finished, ...ids]) };
}

/** How far a reply to these messages moves the read mark, which covers every earlier message. It
 *  stays where it is while an earlier one waits on the page that the reply does not finish. */
export function readsThrough(page: ReviewPage | null, conversationId: string, sequences: readonly number[]): number {
  const last = Math.max(0, ...sequences);
  return partsOnPage(page).some(({ message, ended }) => !ended && message?.conversation_id === conversationId
    && message.sequence < last && !sequences.includes(message.sequence)) ? 0 : last;
}

/** With no answer about the start of the visit, all that stands here was waiting. */
export function positionsOnPage(page: ReviewPage | null): Positions {
  const positions: Record<string, number> = {};
  for (const { message } of partsOnPage(page))
    if (message) positions[message.conversation_id] = Math.max(positions[message.conversation_id] ?? 0, message.sequence);
  return positions;
}
