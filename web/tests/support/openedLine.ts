import ConversationTranscript from "../../src/components/conversation/ConversationTranscript.svelte";
import { openedRowsOf, placeInTranscript } from "../../src/lib/conversation/openedRows";

/** The transcript as it draws after the person pressed one line of it. */
export function transcriptWithOpenLine(part = ""): typeof ConversationTranscript {
  openedRowsOf("opened").lines.add(`row/${part}`);
  return ((renderer: never, props: never) => {
    placeInTranscript(() => ({ conversationId: "opened", rowKey: "row" }));
    return ConversationTranscript(renderer, props);
  }) as unknown as typeof ConversationTranscript;
}
