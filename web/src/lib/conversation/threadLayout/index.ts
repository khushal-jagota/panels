import type { TranscriptRow } from "../transcript";

export type ThreadItem = {
  kind: "row";
  key: string;
  row: TranscriptRow;
  behindTheFoldOf: string | null;
};
