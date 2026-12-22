import type { TranscriptRow, ToolCallRow } from "../transcript";
import type { ConversationTurnEnding } from "../wire";

export type ThreadItem =
  | {
      kind: "row";
      key: string;
      row: TranscriptRow;
      behindTheFoldOf: string | null;
    }
  | {
      kind: "turn";
      key: string;
      turnKey: string;
      settled: boolean;
      stopped: boolean;
      /**
       * The start time uses the sender's browser clock and durationSeconds comes from the record,
       * so never subtract one from the other.
       */
      startedAtUnixMilliseconds: number | null;
      ending: ConversationTurnEnding | null;
      isLatest: boolean;
      durationSeconds: number | null;
      toolCallCount: number;
      foldedMessageCount: number;
    }
  | {
      kind: "work_group";
      key: string;
      turnKey: string;
      entries: readonly ToolCallRow[];
      settled: boolean;
    };

type OpenTurn = {
  turnKey: string;
  startedAt: number | null;
  startedAtUnixMilliseconds: number | null;
  anchorIndex: number | null;
  groupIndexes: number[];
  openGroupIndex: number | null;
  /**
   * Assumes recipients of message_to_owner events are owners; if recipients broaden, the
   * recipient-sensitive projection must change too.
   */
  messageIndexes: number[];
  keepsHeadWhenEnded: boolean;
};

const NO_TURN: OpenTurn = {
  turnKey: "turn:none",
  startedAt: null,
  startedAtUnixMilliseconds: null,
  anchorIndex: null,
  groupIndexes: [],
  openGroupIndex: null,
  messageIndexes: [],
  keepsHeadWhenEnded: false
};

export function threadItems(
  rows: readonly TranscriptRow[],
  rowIsVisible: (row: TranscriptRow) => boolean = () => true
): ThreadItem[] {
  const items: ThreadItem[] = [];
  // Remove the heads of ended turns that left nothing in view only after layout is done, so that
  // no recorded index moves.
  const droppedHeads = new Set<number>();
  let turn: OpenTurn = { ...NO_TURN };

  function settleTurn(
    endedAt: number | null,
    stopped: boolean,
    ending: ConversationTurnEnding | null
  ): void {
    const folded = turn.messageIndexes.slice(0, -1);
    for (const messageAt of folded) {
      const said = items[messageAt];
      if (said?.kind === "row") {
        items[messageAt] = { ...said, behindTheFoldOf: turn.turnKey };
      }
    }
    const at = turn.anchorIndex;
    if (at !== null && !stopped && !turn.keepsHeadWhenEnded) droppedHeads.add(at);
    if (at !== null) {
      const anchor = items[at];
      if (anchor?.kind === "turn") {
        items[at] = {
          ...anchor,
          settled: true,
          stopped,
          ending,
          foldedMessageCount: folded.length,
          durationSeconds:
            stopped || turn.startedAt === null || endedAt === null
              ? null
              : Math.max(0, endedAt - turn.startedAt)
        };
      }
    }
    for (const groupAt of turn.groupIndexes) {
      const group = items[groupAt];
      if (group?.kind === "work_group") {
        items[groupAt] = { ...group, settled: true };
      }
    }
    turn = { ...NO_TURN };
  }

  function countToolCalls(): void {
    const at = turn.anchorIndex;
    if (at === null) return;
    const anchor = items[at];
    if (anchor?.kind !== "turn") return;
    let total = 0;
    for (const groupAt of turn.groupIndexes) {
      const group = items[groupAt];
      if (group?.kind === "work_group") total += group.entries.length;
    }
    items[at] = { ...anchor, toolCallCount: total };
  }

  for (const row of rows) {
    const visible = rowIsVisible(row);
    if (row.kind === "tool_call") {
      if (!visible) continue;
      const openAt = turn.openGroupIndex;
      const open = openAt === null ? null : items[openAt];
      if (openAt !== null && open?.kind === "work_group") {
        items[openAt] = { ...open, entries: [...open.entries, row] };
      } else {
        turn.openGroupIndex = items.length;
        turn.groupIndexes = [...turn.groupIndexes, items.length];
        items.push({
          kind: "work_group",
          key: `work:${row.key}`,
          turnKey: turn.turnKey,
          entries: [row],
          settled: false
        });
      }
      countToolCalls();
      continue;
    }

    if (row.kind !== "plan_updated" && row.kind !== "token_usage") {
      turn.openGroupIndex = null;
    }

    if (row.kind === "plan_updated") {
      continue;
    }

    const rowIndex = visible ? items.length : null;
    if (visible) items.push({ kind: "row", key: row.key, row, behindTheFoldOf: null });

    if (row.kind === "agent_message" && visible) turn.keepsHeadWhenEnded = true;

    if (
      row.kind === "agent_message"
      && !row.toOwner
      && turn.anchorIndex !== null
      && rowIndex !== null
    ) {
      turn.messageIndexes = [...turn.messageIndexes, rowIndex];
    }

    if ((row.kind === "agent_turn_started" || (row.kind === "prompt" && row.mode !== "steer")) && turn.startedAt === null) {
      // A steer receipt joins its existing turn and never resets it, even when its provider
      // answer arrives late.
      turn = {
        turnKey: `turn:${row.key}`,
        startedAt: row.createdAt,
        startedAtUnixMilliseconds: row.kind === "prompt" ? row.sentAtUnixMilliseconds : row.createdAt * 1000,
        anchorIndex: items.length,
        groupIndexes: [],
        openGroupIndex: null,
        messageIndexes: [],
        keepsHeadWhenEnded: visible
      };
      items.push({
        kind: "turn",
        key: `turn:${row.key}`,
        turnKey: `turn:${row.key}`,
        settled: false,
        stopped: false,
        startedAtUnixMilliseconds: row.kind === "prompt" ? row.sentAtUnixMilliseconds : row.createdAt * 1000,
        ending: null,
        isLatest: false,
        durationSeconds: null,
        toolCallCount: 0,
        foldedMessageCount: 0
      });
      continue;
    }

    if (row.kind === "turn_ended" || row.kind === "turn_stopped") {
      settleTurn(
        row.createdAt,
        row.kind === "turn_stopped",
        row.kind === "turn_ended" ? row.ending : null
      );
    }
  }

  const laidOut = droppedHeads.size === 0 ? items : items.filter((_, at) => !droppedHeads.has(at));

  for (let at = laidOut.length - 1; at >= 0; at -= 1) {
    const item = laidOut[at];
    if (item?.kind !== "turn") continue;
    laidOut[at] = { ...item, isLatest: true };
    break;
  }

  return laidOut;
}
