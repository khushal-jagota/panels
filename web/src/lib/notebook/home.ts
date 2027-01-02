/** All that the notebook asks of the home. */
import type { NotebookReads } from "../../../../server/shared/notebook";
import type { Send, ThrowAwayUnsent, Unsent } from "../things";
import { inventedHome } from "./invented.svelte";

export interface NotebookHome {
  read<Read extends keyof NotebookReads>(read: Read, question: NotebookReads[Read]["question"]): Promise<NotebookReads[Read]["answer"]>;
  readonly send: Send;
  readonly unsent: Unsent;
  readonly throwAwayUnsent: ThrowAwayUnsent;
}

// The real one is `notebook_request` for a read and "Not sent yet" of `lib/things` for the rest.
export const home: NotebookHome = inventedHome();
