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
