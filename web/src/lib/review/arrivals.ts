import { waitingPart } from "./work";
import type { NavigationReviewProposalItem, ReviewAskItem, ReviewMessageItem, ReviewPart } from "../navigation/contracts";
import { serverTimeAt } from "../serverClock";
import type { WebReviewCard } from "./queue";

export interface PagePart {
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
  /** Start of this visible visit in device milliseconds, or null while hidden. */
  visibleSince: number | null;
  card: WebReviewCard;
  inQueue: boolean;
  /** The parts that came in together are one group. */
  groups: readonly (readonly PagePart[])[];
  /** The parts that the owner finished. The queue can still hold them at the next arrival. */
  finished: ReadonlySet<string>;
  /** The message of each conversation whose reply box holds the owner's own draft. The others have
   *  a box of their own. */
  sharesDraft: Readonly<Record<string, string>>;
}

export const partsOnPage = (page: ReviewPage | null): PagePart[] => page?.groups.flat() ?? [];

function pagePart(part: ReviewPart, late: boolean): PagePart {
  const { id } = part;
  if (part.review_item_type === "proposal") return { id, origin: "proposal", late, ended: false, proposal: part };
  return { id, origin: id, late, ended: false, ...(part.review_item_type === "message" ? { message: part } : { ask: part }) };
}

/** What the queue waits for on this card, in the order of the queue. */
function waitingParts({ item }: WebReviewCard, visibleSince: number | null, readStartedAt: number | undefined): PagePart[] {
  if (item.review_item_type === "claims") return [{ id: "claims", origin: "claims", late: false, ended: false, claims: true }];
  const opened = visibleSince === null ? null : serverTimeAt(visibleSince);
  const second = opened === null ? null : Math.floor(opened / 1000);
  const readWhileOpen = visibleSince !== null && readStartedAt !== undefined && readStartedAt >= visibleSince;
  return item.parts.map((part) => {
    if (second === null || opened === null) return pagePart(part, false);
    if (part.waiting_since !== second) return pagePart(part, part.waiting_since > second);
    // A queue read after opening can reveal a message sent before opening in the same second.
    return pagePart(part, part.review_item_type === "message" && part.sent_at_ms != null
      ? part.sent_at_ms > opened : readWhileOpen);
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
): ReviewPage | null {
  if (!before && !news) return null;
  const card = news ?? before!.card;
  const inQueue = news === undefined ? before!.inQueue : news !== null;
  const finished = before?.finished ?? new Set<string>();
  const continued = before !== null && visibleSince === before.visibleSince;
  const same = continued && card === before.card && inQueue === before.inQueue;
  const stood = partsOnPage(before);
  const waiting = new Map((news === undefined ? stood.filter(({ ended }) => !ended) : news ? waitingParts(news, continued ? visibleSince : null, readStartedAt) : [])
    .filter(({ id }) => !finished.has(id)).map((part) => [part.id, part]));
  // The queue can still hold a part for a moment after the owner's act, which is not yet its end.
  const gone = new Set(stood.filter((part) => finished.has(part.id) || (!waiting.has(part.id) && actedOn(part))).map(({ id }) => id));
  const neverLoaded = new Set(stood.filter((part) => !waiting.has(part.id) && !loaded(part)).map(({ id }) => id));
  if (same && !gone.size && !neverLoaded.size) return before;
  const known = new Set(stood.map(({ id }) => id));
  const added = [...waiting.values()].filter(({ id }) => !known.has(id));
  const groups = (continued ? before.groups : [stood]).map((group) =>
    group.filter(({ id }) => !gone.has(id) && !neverLoaded.has(id)).map((part) => {
      const now = waiting.get(part.id);
      const late = continued && part.late;
      return now ? { ...now, late } : { ...part, late, ended: true };
    })
  ).filter((group) => group.length > 0);
  const waitingAtOpen = added.filter(part => !part.late);
  if (waitingAtOpen.length) (groups[0] ??= []).push(...waitingAtOpen);
  const arrivals = added.filter(part => part.late);
  if (arrivals.length) groups.push(arrivals);
  if (!waitingPart(groups.flat()) && (gone.size > 0 || !groups.length)) return null;
  const first = Object.fromEntries(groups.flat().flatMap(({ id, message }) => message ? [[message.conversation_id, id]] : []).reverse());
  const sharesDraft = { ...first, ...before?.sharesDraft };
  return { visibleSince, card, inQueue, groups, finished, sharesDraft };
}

export function finishParts(page: ReviewPage, ids: readonly string[]): ReviewPage {
  return { ...page, finished: new Set([...page.finished, ...ids]) };
}

/** Whether an earlier message of the same conversation still waits on the page. */
export function earlierWaits(page: ReviewPage, { conversation_id, sequence }: ReviewMessageItem): boolean {
  return partsOnPage(page).some(({ message, ended }) => !ended && message?.conversation_id === conversation_id && message.sequence < sequence);
}
