<script lang="ts">
  import MessageState from "./conversation/MessageState.svelte";
  import { queuedMessageLabel } from "../lib/conversation/heldPrompts";
  import { uploadPresentation } from '../lib/conversation/sentMessages/display';
  import type { SentMessage } from '../lib/conversation/sentMessages/fate';
  import type { ReviewReplyComposer } from '../lib/review/replyComposer.svelte';
  import { messageNotDelivered } from '../lib/conversation/transcript';
  import { returnedReplyNote } from '../lib/review/replyRecovery.svelte';

  /** The destination's one line, as another screen left it: messages waiting their turn, and
   *  messages that stepped out of it with Try Again, Edit and Remove. The box shows Review's own
   *  replies. One that could not come back into it is here, with Edit and Remove. */
  let { composer, sequences = [] }: {
    composer: ReviewReplyComposer;
    /** The messages of the box. A reply can still be on its way from the own box that one of them had. */
    sequences?: readonly number[];
  } = $props();
  let busy = $state(false);
  const messages = $derived([...composer.messagesAboveTheBox, ...composer.sentFromOwnBoxes(sequences)].sort((one, other) => one.sentAtUnixMilliseconds - other.sentAtUnixMilliseconds));

  function wordsOf(message: SentMessage): string {
    return queuedMessageLabel(message.content);
  }
  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    try { await action(); } finally { busy = false; }
  }
</script>

{#if messages.length}
  <ul class="review-sent-line" aria-label="Messages still on their way">
    {#each messages as message (message.messageId)}
      {@const shown = uploadPresentation(message)}
      {@const own = composer.couldNotReturn(message)}
      {@const failure = own ? returnedReplyNote(message.fate) : shown?.failed ? shown.note : message.fate.kind === 'refused' ? message.fate.reason : message.fate.kind === 'no_answer' && message.fate.neverArrived ? 'Not delivered' : null}
      {@const failed = failure !== null}
      <li class="review-sent-line-message" class:review-sent-line-message--failed={failed}
        data-review-sent-line={message.messageId} data-review-sent-line-state={failed ? 'failed' : 'waiting'}>
        <span class="review-sent-line-words">{wordsOf(message) || 'Attachment'}</span>
        {#if failed}
          <span class="review-sent-line-note">{failure?.startsWith("Not delivered") ? failure : messageNotDelivered(failure ?? "")}</span>
          <span class="review-sent-line-actions">
            {#if !own}<button type="button" data-review-sent-line-retry disabled={busy} onclick={() => void act(() => composer.retryInLine(message))}>Try again</button>{/if}
            <button type="button" data-review-sent-line-edit disabled={busy} onclick={() => void act(() => composer.edit(message))}>Edit</button>
            <button type="button" data-review-sent-line-remove disabled={busy} onclick={() => void act(() => composer.removeFromLine(message))}>Remove</button>
          </span>
        {:else}
          <MessageState {message} {busy} review again={() => void act(() => composer.sendAgain(message))}/>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .review-sent-line{list-style:none;margin:0 0 var(--space-2);padding:0;display:flex;flex-direction:column;gap:var(--space-1)}
  .review-sent-line-message{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--space-1) var(--space-2);font-size:var(--type-sm);line-height:1.5;color:var(--text-muted)}
  .review-sent-line-words{flex:1 1 12rem;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-default)}
  .review-sent-line-note{color:var(--text-faint)}
  .review-sent-line-message--failed .review-sent-line-note{color:var(--accent-error)}
  .review-sent-line-actions{display:inline-flex;gap:var(--space-2)}
  .review-sent-line-actions button{border:0;background:none;padding:0;font:inherit;color:var(--text-default);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
  .review-sent-line-actions button:disabled{opacity:.5;cursor:default}
</style>
