import type { ReviewMessageItem } from "../navigation/contracts";

/** The parts of the open card. The parts that came in together are one group. */
export interface Arrivals {
  cardKey: string;
  groups: string[][];
}

/** Every part that is new since the last call goes below the parts that are already there. */
export function withArrivals(before: Arrivals | null, cardKey: string, parts: string[]): Arrivals {
  const stood = before?.cardKey === cardKey ? before.groups : [];
  const known = new Set(stood.flat());
  const groups = [
    ...stood.map((group) => group.filter((part) => parts.includes(part))),
    parts.filter((part) => !known.has(part)),
  ];
  return { cardKey, groups: groups.filter((group) => group.length > 0) };
}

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
}

/** The runs of the open card, by conversation. */
export interface MessageRuns {
  cardKey: string;
  runs: Readonly<Record<string, readonly MessageRun[]>>;
}

/** Every message that is newer than the runs on the card starts a run of its own. */
export function withLateMessages(
  before: MessageRuns | null,
  cardKey: string,
  messages: readonly Pick<ReviewMessageItem, "conversation_id" | "latest_sequence">[],
): MessageRuns {
  const open = before?.cardKey === cardKey ? before : null;
  const runs: Record<string, readonly MessageRun[]> = {};
  for (const { conversation_id, latest_sequence } of messages) {
    const stood = open?.runs[conversation_id] ?? [];
    const last = stood.at(-1);
    const through = last?.through ?? null;
    const newer = !last || (through !== null && (latest_sequence ?? 0) > through);
    runs[conversation_id] = newer
      ? [...stood, { after: through ?? 0, through: null, first: null, late: open !== null, finished: false }]
      : stood;
  }
  // The finished runs stay, because the queue can still hold their messages at the next arrival.
  for (const [conversation, stood] of Object.entries(open?.runs ?? {}))
    if (!(conversation in runs) && stood.every(({ finished }) => finished)) runs[conversation] = stood;
  const same = open && Object.keys(open.runs).length === Object.keys(runs).length
    && Object.entries(runs).every(([conversation, now]) => open.runs[conversation] === now);
  return same ? open : { cardKey, runs };
}

function changeRun(before: MessageRuns, conversation: string, after: number, change: Partial<MessageRun>): MessageRuns {
  const runs = (before.runs[conversation] ?? []).map((run) => (run.after === after ? { ...run, ...change } : run));
  return { ...before, runs: { ...before.runs, [conversation]: runs } };
}

/** The card of a run has read its messages. */
export function runShown(before: MessageRuns, conversation: string, after: number, through: number, first: number | null): MessageRuns {
  const run = before.runs[conversation]?.find((each) => each.after === after);
  return !run || run.through !== null ? before : changeRun(before, conversation, after, { through, first });
}

/** The server keeps one read mark for each conversation, so a run below an open one moves no mark. */
export function finishRun(before: MessageRuns, conversation: string, after: number): { runs: MessageRuns; readThrough: number | null } {
  const runs = changeRun(before, conversation, after, { finished: true });
  const all = runs.runs[conversation]!;
  const open = all.findIndex(({ finished }) => !finished);
  return { runs, readThrough: (open < 0 ? all : all.slice(0, open)).at(-1)?.through ?? null };
}
