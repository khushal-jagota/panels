import type { ThreadItem } from '../../../lib/conversation/threadLayout';
import type { ConversationViewItem, ConversationViewRow, ViewOrder } from '../../../lib/conversation/view/contracts';
import { MessageExits } from '../../../lib/conversation/messageExits';
import {
  isMessageOutcomeRowKind,
  belongsInQueueTray,
  queuePosition,
  type SentMessage,
} from '../../../lib/conversation/sentMessages/fate';
import { compareItems, type ConversationViewReader } from '../../../lib/conversation/view/reader.svelte';
import { selectThreadOutput } from '../../../lib/conversation/threadOutput';
import { streamTravelFits, type LatestPlacementIntent } from './placement';
import { NEAR_NEWEST_LINE_PIXELS, SENT_MESSAGE_TOP_GAP_PIXELS } from './viewportConfiguration';

type FocusRow = { node: HTMLElement; height: number; width: number; working: boolean };
type Latest = LatestPlacementIntent<ConversationViewReader>;
type Question = {
  kind: 'question';
  messageId: string;
  phase: 'pending' | 'sliding' | 'held';
  displayKey: string | null;
  rowKey: string | null;
  roomed: boolean;
  /** Whether the thread stood at its end when this was sent. */
  following: boolean;
  dockTop: number | null;
};
type Target = { kind: 'history' } | Question | { kind: 'newest'; latest?: Latest };
export type Navigation = 'up' | 'down' | 'either';

/** The ledger owns delivery. Only the composer can start a question move.
 * In particular, seeing an outgoing row again is never another send. */
export class ThreadController {
  private intent = 0;
  private target = $state.raw<Target>({ kind: 'newest' });
  private gesture: { direction: Navigation; top: number; moved: boolean } | null = null;
  private previous: MessageDisplaySlot[] = [];
  private initial: MessageDisplaySlot<ThreadItem>[] = [];
  private conversation: string | null = null;
  private revision = $state(0);
  readonly exits: MessageExits<MessageDisplaySlot>;
  readonly initialExits: MessageExits<MessageDisplaySlot<ThreadItem>>;

  constructor(focus: () => boolean) {
    this.exits = new MessageExits(focus);
    this.initialExits = new MessageExits(focus);
  }

  messages(messages: readonly SentMessage[], withdrawn: ReadonlySet<string>) {
    const ordered = [...messages].sort((a, b) => a.sentAtUnixMilliseconds - b.sentAtUnixMilliseconds);
    const queue = ordered.filter(belongsInQueueTray).sort((a, b) => queuePosition(a) - queuePosition(b));
    const hidden = new Set(withdrawn);
    for (const message of queue) hidden.add(message.displayMessageId ?? message.messageId);
    return { queue, hidden, transcript: ordered.filter((message) => !belongsInQueueTray(message)) };
  }

  /** A conversation can display the first send before it has a reader. */
  firstPage(
    id: string,
    shown: readonly ThreadItem[],
    outgoing: readonly SentMessage[],
    hidden: ReadonlySet<string>,
  ) {
    this.revision;
    if (this.conversation !== id) {
      this.conversation = id;
      this.initial = [];
      this.previous = [];
    }
    const place = new Map(shown.map((item, index) => [item, index + 1]));
    const previous = this.initial.filter((slot) => !hidden.has(slot.key));
    const next = reconcileDisplaySlots(
      previous,
      shown,
      (item) => ({
        key: item.key,
        order: { sequence: place.get(item) ?? 0, slot: 0 },
        messageId:
          item.kind === 'row' && 'senderMessageId' in item.row ? (item.row.senderMessageId ?? null) : null,
      }),
      outgoing,
      hidden,
    );
    this.initial = this.initialExits.retain(next, previous, () => {
      this.revision++;
    });
    return this.initial;
  }

  project(reader: ConversationViewReader, outgoing: readonly SentMessage[], hidden: ReadonlySet<string>) {
    this.revision;
    this.initial = [];
    if (this.conversation !== reader.id) {
      this.conversation = reader.id;
      this.previous = [];
    }
    const everyItem = new Map<string, ConversationViewItem>();
    for (const page of reader.pages) for (const item of page.items) everyItem.set(item.key, item);
    // Keep a task on the timeline until its parent's page arrives. Collect the
    // card contents in transcript order, even when a later page supplies the link.
    const runSteps = new Map<string, ConversationViewRow[]>();
    const items = [...everyItem.values()]
      .sort(compareItems)
      .filter((item) => {
        if (item.kind === 'work_group') return reader.lens === 'full';
        if (item.kind !== 'row') return true;
        const parent = item.parent_task_key && everyItem.get(item.parent_task_key);
        const linked = parent && parent.kind === 'row' && parent.row_kind === 'background_task_started';
        const key = linked ? parent.key : item.row_kind === 'tool_call' ? item.work_group_key : null;
        if (key) {
          const steps = runSteps.get(key) ?? [];
          steps.push(item);
          runSteps.set(key, steps);
        }
        if (linked) return false;
        if (item.row_kind === 'tool_call') {
          if (
            reader.lens !== 'full' &&
            (item.work_group_key !== null ||
              (item.body.kind === 'inline' &&
                item.body.value.kind === 'tool_call' &&
                !item.body.value.launches_subagent))
          )
            return false;
          const group = item.work_group_key && everyItem.get(item.work_group_key);
          if (group && group.kind === 'work_group' && group.entry_count > 1) return false;
        }
        if (reader.lens === 'full' || item.fold_rule !== 'earlier_message' || item.turn_key === null)
          return true;
        const turn = everyItem.get(item.turn_key);
        return (
          turn?.kind !== 'turn' ||
          !turn.settled ||
          turn.latest_message_key === item.key ||
          reader.isExpanded({ kind: 'turn', key: turn.key })
        );
      });
    const previous = this.previous.filter((slot) => !hidden.has(slot.key));
    const next = reconcileDisplaySlots(previous, items, viewSlotItem, outgoing, hidden, reader.coverage);
    this.previous = this.exits.retain(next, previous, () => {
      this.revision++;
    });
    return { everyItem, items, runSteps, slots: orderTurns(this.previous), liveOutput: selectThreadOutput(reader) };
  }

  get history() {
    return this.target.kind === 'history';
  }
  get question() {
    return this.target.kind === 'question' ? this.target : null;
  }
  get latest() {
    return this.target.kind === 'newest' ? (this.target.latest ?? null) : null;
  }
  get atEnd() {
    return this.target.kind === 'newest' && !this.target.latest;
  }

  captureIntent() {
    const intent = this.intent;
    return () => this.intent === intent;
  }

  private select(target: Target) {
    this.intent++;
    this.latest?.controller?.abort();
    this.target = target;
    this.gesture = null;
  }

  /** A reader can be created by the very send that opened the dock. Only
   * carry that question into its own conversation, never across lenses. */
  changeReader(
    previous: ConversationViewReader | null,
    next: ConversationViewReader | null,
    outgoing: readonly SentMessage[],
    history: boolean,
  ) {
    const question = this.question;
    const first =
      !previous && question && outgoing.some((message) => message.messageId === question.messageId);
    const dock =
      question?.phase === 'pending' &&
      previous &&
      !previous.transcript &&
      previous.id === next?.id &&
      previous.lens === next.lens;
    if (!first && !dock) this.open(history);
  }

  openDock() {
    if (this.question?.phase !== 'pending') this.open(false);
  }

  open(history: boolean) {
    this.select(history ? { kind: 'history' } : { kind: 'newest' });
  }
  send(messageId: string) {
    this.select({
      kind: 'question',
      messageId,
      phase: 'pending',
      displayKey: null,
      rowKey: null,
      roomed: false,
      following: this.atEnd,
      dockTop: null,
    });
  }
  jump(latest: Latest) {
    this.select({ kind: 'newest', latest });
  }

  /** A short Focus bubble stays at the end. Tall questions start at their first line. A steer
   * into a reply that already fills the view has no answer to make room for, so a thread that
   * follows the reply stays there. From history, or from the opening dock, it still travels. */
  measureQuestion(focus: boolean, height: number, available: number, room: number, reply: 'none' | 'presenting' | 'ready') {
    const question = this.question;
    if (!question) return;
    if (room > 0) question.roomed = true;
    if (question.phase === 'pending') {
      const answered = question.following && question.dockTop === null && room === 0 && reply !== 'none';
      if (answered || (focus && height + SENT_MESSAGE_TOP_GAP_PIXELS < available)) this.open(false);
      else this.target = { ...question, phase: 'sliding' };
    } else if (question.phase === 'held' && room === 0 && (question.roomed || reply === 'ready')) {
      this.open(false);
    }
  }

  settled(question: Question) {
    if (this.question === question) this.target = { ...question, phase: 'held' };
  }

  layout(arrival: boolean) {
    if (this.question?.phase === 'pending') return 'dock';
    if (this.question?.phase === 'held') return 'question';
    return this.atEnd && !arrival ? 'newest' : 'stay';
  }

  /** Permit travel only for its cause. Losing the budget for a line changes
   * the move to an instant placement, never the reader's target. */
  movement(input: {
    focus: boolean;
    reply: boolean;
    awaitingBody: boolean;
    distance: number;
    arrival: number;
  }) {
    if (this.latest) return this.latest.cause === 'latest' ? 'jump' : 'recover';
    if (this.history) return 'stay';
    if (this.question) return this.question.phase;
    if (input.reply) return input.focus ? 'newest' : 'reply';
    if (input.awaitingBody) return 'wait';
    return streamTravelFits(input.distance, input.arrival) ? 'line' : 'newest';
  }

  /** Only a tail addition can slide the existing bubbles together. No
   * restoration, reordering, or change to a retained row's dimensions. */
  allowFocusMotion(before: readonly FocusRow[], after: readonly FocusRow[], docking: boolean) {
    if (!this.atEnd || docking || !before.length) return false;
    const kept = before.at(-1)?.working ? before.length - 1 : before.length;
    return (
      after.length > kept &&
      before
        .slice(0, kept)
        .every(
          (row, i) =>
            row.node === after[i].node && row.height === after[i].height && row.width === after[i].width,
        ) &&
      after.slice(kept).some((row) => !row.working || !before.at(-1)?.working)
    );
  }

  get hasGesture() {
    return this.gesture !== null;
  }
  startGesture(direction: Navigation, top: number) {
    this.intent++;
    this.gesture = { direction, top, moved: false };
  }
  wrote(top: number) {
    if (this.gesture) this.gesture.top = top;
  }
  scrollEnd() {
    // A canceled animation can end before the browser applies the next wheel delta.
    if (this.gesture?.moved) this.gesture = null;
  }
  scroll(top: number, max: number, atEnd: boolean) {
    const gesture = this.gesture;
    if (!gesture) return;
    const delta = Math.max(0, top) - Math.min(gesture.top, max);
    if (
      Math.abs(delta) < 0.5 ||
      (delta < 0 && gesture.direction === 'down') ||
      (delta > 0 && gesture.direction === 'up')
    )
      return;
    gesture.moved = true;
    gesture.top = top;
    this.latest?.controller?.abort();
    this.target = delta > 0 && atEnd ? { kind: 'newest' } : { kind: 'history' };
  }
  showLatest(unloaded: boolean, distance: number, height: number, clipped: boolean) {
    return (
      !!this.latest ||
      unloaded ||
      (this.history && height > 0 && (clipped || distance > NEAR_NEWEST_LINE_PIXELS))
    );
  }
}

/** What the slot ledger needs from a record item: its key, its place, and which sent message
 *  it answers for, if any. */
export type SlotItem = { key: string; order: ViewOrder; messageId: string | null };

export type MessageDisplaySlot<T = ConversationViewItem> = {
  key: string;
  order: ViewOrder;
  item: T | null;
  local: SentMessage | null;
};
export function isMessageRow(item: ConversationViewItem): boolean {
  return item.kind === 'row' && isMessageOutcomeRowKind(item.row_kind);
}
export function viewSlotItem(item: ConversationViewItem): SlotItem {
  return {
    key: item.key,
    order: item.order,
    messageId: item.kind === 'row' && isMessageRow(item) ? item.sender_message_id : null,
  };
}
/** Local keys survive delivery. Recompute the pending tail on every snapshot:
 * the first page can arrive after the ledger, and server order always wins. */
export function reconcileDisplaySlots<T>(
  previous: readonly MessageDisplaySlot<T>[],
  items: readonly T[],
  identify: (item: T) => SlotItem,
  outgoing: readonly SentMessage[],
  withdrawnDisplayIds: ReadonlySet<string> = new Set(),
  conversationEndSequence: number | null = null,
): MessageDisplaySlot<T>[] {
  const known = items.map((item) => ({ item, slot: identify(item) }));
  const bySender = new Map(
    known.flatMap((entry) => (entry.slot.messageId ? [[entry.slot.messageId, entry] as const] : [])),
  );
  const locals = new Map(outgoing.map((m) => [m.displayMessageId ?? m.messageId, m]));
  const claimed = new Set<string>();
  const slots: MessageDisplaySlot<T>[] = [];
  const end = Math.max(known.at(-1)?.slot.order.sequence ?? 0, conversationEndSequence ?? 0);
  for (const old of previous) {
    if (old.local && !locals.has(old.key) && bySender.has(old.local.messageId))
      locals.set(old.key, old.local);
  }
  let offset = 0;
  for (const [key, local] of locals) {
    if (withdrawnDisplayIds.has(key)) continue;
    const entry = bySender.get(local.messageId);
    if (entry) claimed.add(entry.slot.key);
    slots.push({
      key,
      local,
      item: entry?.item ?? null,
      order: entry?.slot.order ?? { sequence: end + 0.5, slot: offset++ },
    });
  }
  for (const { item, slot } of known)
    if (!claimed.has(slot.key))
      slots.push({ key: `record:${slot.key}`, order: slot.order, item, local: null });
  return slots.sort((a, b) => a.order.sequence - b.order.sequence || a.order.slot - b.order.slot);
}

/** Place a turn line after its last row, including a steer. */
function orderTurns(displaySlots: MessageDisplaySlot[]) {
  const turnOf = (item: ConversationViewItem | null): string | null =>
    item === null ? null : item.kind === 'turn' ? item.key : item.turn_key;
  const lastSlot = new Map<string, number>();
  displaySlots.forEach((slot, index) => {
    const key = turnOf(slot.item);
    if (key !== null) lastSlot.set(key, index);
  });
  const after = new Map<number, MessageDisplaySlot[]>();
  const result: MessageDisplaySlot[] = [];
  displaySlots.forEach((slot, index) => {
    const end = slot.item?.kind === 'turn' ? (lastSlot.get(slot.item.key) ?? index) : index;
    if (end > index) after.set(end, [...(after.get(end) ?? []), slot]);
    else result.push(slot);
    result.push(...(after.get(index) ?? []));
  });
  return result;
}
