import type { NavigationReviewProposalItem, ReviewAskItem, ReviewMessageItem } from "../navigation/contracts";
import { reviewProposalIdentity } from "../navigation/presentation";
import { messagesOf } from "./prepare";
import { askKey, type WebReviewCard } from "./queue";

/** The messages of one conversation that came in together. They are one part of the open card. */
export interface MessageRun {
  /** The run holds the messages after this one. 0 is the first run, which holds every unread message. */
  after: number;
  /** The newest and the first message of the run, or null until its card has read them. */
  through: number | null;
  first: number | null;
  /** It came in while the card was open. */
  late: boolean;
  finished: boolean;
  /** The queue no longer waits for it, and the owner did not finish it here. */
  ended: boolean;
}

/** The runs of the open card, by conversation. */
export type MessageRuns = Readonly<Record<string, readonly MessageRun[]>>;

export interface PagePart {
  id: string;
  /** Names the part for a file that opens from it. Versions of one proposal share it. */
  origin: string;
  /** The queue no longer waits for it. It stays, without its own buttons, until the owner acts. */
  ended: boolean;
  ask?: ReviewAskItem;
  proposal?: NavigationReviewProposalItem;
  message?: { item: ReviewMessageItem; after: number };
  claims?: true;
}

/** The open card and all that stands on it. */
export interface ReviewPage {
  card: WebReviewCard;
  inQueue: boolean;
  /** The parts that came in together are one group. */
  groups: readonly (readonly PagePart[])[];
  runs: MessageRuns;
}

export const partsOnPage = (page: ReviewPage | null): PagePart[] => page?.groups.flat() ?? [];

const newRun = (after: number, late: boolean): MessageRun => ({ after, through: null, first: null, late, finished: false, ended: false });

function marked(runs: readonly MessageRun[], ended: (run: MessageRun) => boolean): readonly MessageRun[] {
  return runs.every((run) => run.ended === ended(run)) ? runs : runs.map((run) => ({ ...run, ended: ended(run) }));
}

/** Every message that is newer than the runs on the card starts a run of its own. */
function withLateMessages(open: MessageRuns | null, messages: readonly ReviewMessageItem[]): MessageRuns {
  const runs: Record<string, readonly MessageRun[]> = {};
  for (const { conversation_id, latest_sequence, owner_read_through_sequence } of messages) {
    const stood = open?.[conversation_id] ?? [];
    const last = stood.at(-1);
    const newer = !last || (last.through !== null && (latest_sequence ?? 0) > last.through);
    const now = marked(stood, ({ through }) => through !== null && through <= owner_read_through_sequence);
    runs[conversation_id] = newer ? [...now, newRun(last?.through ?? 0, open !== null)] : now;
  }
  // They stay, because the queue can still hold a finished message at the next arrival.
  for (const [conversation, stood] of Object.entries(open ?? {}))
    runs[conversation] ??= marked(stood, () => true);
  const same = open && Object.keys(runs).length === Object.keys(open).length && Object.entries(runs).every(([conversation, now]) => open[conversation] === now);
  return same ? open : runs;
}

const messagePartId = (conversation: string, after: number) => `message:${conversation}:${after}`;

/** What the queue waits for on this card, in the order of the queue. */
function waitingParts({ item }: WebReviewCard, runs: MessageRuns): PagePart[] {
  if (item.review_item_type === "claims") return [{ id: "claims", origin: "claims", ended: false, claims: true }];
  const ask = item.review_item_type === "ask" ? item : item.review_item_type === "ticket" ? item.ask : null;
  const proposal = item.review_item_type === "ticket" ? item.proposal : null;
  return [
    ...(ask ? [{ id: `ask:${askKey(ask)}`, origin: `ask:${ask.conversation_id}`, ended: false, ask }] : []),
    ...(proposal ? [{ id: `proposal:${reviewProposalIdentity(proposal)}`, origin: "proposal", ended: false, proposal }] : []),
    ...messagesOf(item).flatMap((message) => (runs[message.conversation_id] ?? []).filter(({ finished, ended }) => !finished && !ended).map(({ after }) => {
      const id = messagePartId(message.conversation_id, after);
      return { id, origin: id, ended: false, message: { item: message, after } };
    })),
  ];
}

/** The page after news from the queue: the card, null when the queue no longer holds it, or
 *  undefined when the queue cannot say. The queue adds a part or marks one as ended. Only the owner
 *  takes one away. After that, a page with only ended parts goes too, and this gives null.
 *  A part that ended before it loaded has nothing to read and no button, so it goes by itself. */
export function withNews(before: ReviewPage | null, news: WebReviewCard | null | undefined, actedOn: (part: PagePart) => boolean, loaded: (part: PagePart) => boolean): ReviewPage | null {
  if (!before && !news) return null;
  const card = news ?? before!.card;
  const inQueue = news === undefined ? before!.inQueue : news !== null;
  const runs = news === undefined ? before!.runs : withLateMessages(before?.runs ?? null, news ? messagesOf(news.item) : []);
  const same = before !== null && card === before.card && inQueue === before.inQueue && runs === before.runs;
  const stood = partsOnPage(before);
  const waiting = new Map((news === undefined ? stood.filter(({ ended }) => !ended) : news ? waitingParts(news, runs) : []).map((part) => [part.id, part]));
  const finished = ({ message }: PagePart) => Boolean(message && runs[message.item.conversation_id]?.find(({ after }) => after === message.after)?.finished);
  // The queue can still hold a part for a moment after the owner's act, which is not yet its end.
  const gone = new Set(stood.filter((part) => finished(part) || (!waiting.has(part.id) && actedOn(part))).map(({ id }) => id));
  const neverLoaded = new Set(stood.filter((part) => !waiting.has(part.id) && !loaded(part)).map(({ id }) => id));
  if (same && !gone.size && !neverLoaded.size) return before;
  const known = new Set(stood.map(({ id }) => id));
  const groups = [
    ...(before?.groups ?? []).map((group) => group.filter(({ id }) => !gone.has(id) && !neverLoaded.has(id)).map((part) => waiting.get(part.id) ?? { ...part, ended: true })),
    [...waiting.values()].filter(({ id }) => !known.has(id)),
  ].filter((group) => group.length > 0);
  if (groups.flat().every(({ ended }) => ended) && (gone.size > 0 || !groups.length)) return null;
  return { card, inQueue, groups, runs };
}

function changeRun(page: ReviewPage, conversation: string, after: number, change: Partial<MessageRun>): ReviewPage {
  const runs = (page.runs[conversation] ?? []).map((run) => (run.after === after ? { ...run, ...change } : run));
  return { ...page, runs: { ...page.runs, [conversation]: runs } };
}

/** The card of a run has read its messages. */
export function runShown(page: ReviewPage, conversation: string, after: number, through: number, first: number | null): ReviewPage {
  const run = page.runs[conversation]?.find((each) => each.after === after);
  return !run || run.through !== null ? page : changeRun(page, conversation, after, { through, first });
}

/** The server keeps one read mark for each conversation, so a run below an open one moves no mark. */
export function finishRun(before: ReviewPage, conversation: string, after: number): { page: ReviewPage; readThrough: number | null } {
  const page = changeRun(before, conversation, after, { finished: true });
  const all = page.runs[conversation] ?? [];
  const open = all.findIndex(({ finished, ended }) => !finished && !ended);
  return { page, readThrough: (open < 0 ? all : all.slice(0, open)).at(-1)?.through ?? null };
}
