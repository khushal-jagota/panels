import { LIVE_FEED_RETRY_MS } from '../liveSocket';
import { heldPromptLenses } from '../conversation/lens';
import { ConversationViewReader } from '../conversation/view/reader.svelte';
import { readConversation } from '../conversation/wire';
import type { SentMessageLedger } from '../conversation/sentMessages/ledger.svelte';

/** The one live feed of a conversation's queue. Every reply box of that conversation shares it. */
export interface QueueWatch {
  refresh(): void;
  close(): void;
}

const open = new Map<string, { watch: QueueWatch; boxes: number }>();

/** The queue tells the ledger which replies the agent's queue holds. */
export function watchQueue(id: string, ledger: SentMessageLedger): QueueWatch {
  const held = open.get(id) ?? { watch: openWatch(id, ledger), boxes: 0 };
  open.set(id, held);
  held.boxes += 1;
  return {
    refresh: held.watch.refresh,
    close: () => {
      held.boxes -= 1;
      if (held.boxes > 0) return;
      open.delete(id);
      held.watch.close();
    },
  };
}

function openWatch(id: string, ledger: SentMessageLedger): QueueWatch {
  const scope = new AbortController();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watching = false;
  let reading = false;
  let requested = false;
  const refresh = async () => {
    requested = true;
    if (reading || scope.signal.aborted) return;
    reading = true;
    try {
      while (requested && !scope.signal.aborted) {
        requested = false;
        const view = await readConversation(id);
        if (scope.signal.aborted) return;
        void ledger.apply({ kind: 'view', conversationId: id, drawn: new Set(), held: view.held_prompts, pending: view.pending_messages,
          shownInLenses: prompt => heldPromptLenses(prompt, 'owner') });
        if (!watching) {
          watching = true;
          void reader.connect().catch(() => undefined);
        }
      }
    } catch {
      scheduleRetry();
    } finally {
      reading = false;
    }
  };
  const scheduleRetry = () => {
    if (scope.signal.aborted || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      void refresh();
    }, LIVE_FEED_RETRY_MS);
  };

  // A subscription can start with the same revision after a change while away.
  // Read again on its first frame, then only when the queue changes or a turn ends.
  let revision: number | undefined;
  let turn: string | null = null;
  const reader = new ConversationViewReader(id, 'full', false, frame => {
    const status = reader.status;
    if (!frame || !status) return;
    if (frame === 'first' || revision !== status.waiting_messages_revision || (turn !== null && turn !== status.turn_key)) {
      void refresh();
    }
    revision = status.waiting_messages_revision;
    turn = status.turn_key;
  });
  void refresh();
  return {
    refresh: () => void refresh(),
    close: () => {
      scope.abort();
      clearTimeout(retry);
      reader.close();
    },
  };
}
