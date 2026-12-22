import { untrack } from 'svelte';
import { AGENT_DID_NOT_CONFIRM, type SentMessageFate } from '../conversation/sentMessages/fate';
import { NOT_SENT_UNREACHABLE } from '../connectionSign';
import type { ReviewReplyComposer } from './replyComposer.svelte';

/** Why a reply came back. */
export function returnedReplyNote(fate: SentMessageFate): string {
  if (fate.kind === 'refused') return `Not sent: ${fate.reason}`;
  const reason = fate.kind === 'uncertain' ? AGENT_DID_NOT_CONFIRM : 'Regular Staff did not confirm the send.';
  return `May not have arrived: ${reason} Sending it again can deliver it twice.`;
}

/** Return refused or uncertain replies once, even if Review closed during the send. */
export function watchReplyRecovery(composer: ReviewReplyComposer): void {
  let returnedText = '';
  $effect(() => {
    const ended = composer.replies.find(reply => ['refused', 'no_answer', 'uncertain'].includes(reply.fate.kind)
      && !composer.couldNotReturn(reply));
    if (!ended || composer.submitting || composer.intakeBusy) return;
    untrack(async () => {
      const fate = ended.fate;
      if (!await composer.edit(ended)) return;
      returnedText = composer.text;
      composer.returnedNote = returnedReplyNote(fate);
    });
  });
  $effect(() => {
    // The note for a reply that waits for Panels stays while the person edits. It goes when Panels is back.
    if (composer.returnedNote && composer.returnedNote !== NOT_SENT_UNREACHABLE && (composer.sending || composer.text !== returnedText)) {
      composer.returnedNote = undefined;
    }
  });
}
