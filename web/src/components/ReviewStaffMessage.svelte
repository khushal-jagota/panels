<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import ReviewReplyInput from './ReviewReplyInput.svelte';
  import ReviewSentLine from './ReviewSentLine.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import { reviewReplyComposer } from '../lib/review/replyComposer.svelte';
  import { messageDraftKey } from '../lib/conversation/composerDraft';
  import type { SendOwner } from '../lib/conversation/ownerSend';
  import { conversationOf } from '../lib/sendAnswers';

  let { to = { id: 'chief', name: 'the Boss' }, onBusy }: {
    /** A Manager, or The Boss with the ID "chief". A new receiver needs a new box. */
    to?: { id: string; name: string };
    onBusy?: (busy: boolean) => void;
  } = $props();
  const owner = untrack((): SendOwner => ({ kind: to.id === 'chief' ? 'chief' : 'manager', id: to.id }));
  const name = $derived(to.id === 'chief' ? 'the Boss' : to.name);
  const composer = reviewReplyComposer({
    draftKey: messageDraftKey(owner),
    attachmentDraftId: messageDraftKey(owner),
    owner,
    destination: () => conversationOf(owner),
  });
  let voiceActive = $state(false);
  let reply = $state<ReviewReplyInput>();
  $effect(() => {
    const active = composer.submitting || composer.intakeBusy || voiceActive;
    untrack(() => onBusy?.(active));
  });
  onMount(() => {
    const unmount = composer.mount();
    return () => { unmount(); onBusy?.(false); };
  });
</script>

<div data-review-staff-message>
  <ReviewSentLine {composer} />
  <ReviewReplyInput bind:this={reply} textKey={composer.textKey} uploadDestination={composer.uploadDestination}
          bind:text={composer.text}
    bind:intakeBusy={composer.intakeBusy} bind:voiceActive attachmentDisabled={!composer.canAttach}
    sendDisabled={!composer.ready} preserveHeight sending={composer.sending} note={composer.returnedNote ?? composer.heldNote}
    placeholder={`Message ${name}…`} label={`Message ${name}`} sendLabel={`Send message to ${name}`}
    onSend={() => composer.send(0)} onError={problem => composer.error = problem} />
  {#if composer.error}<div class="review-chief-error"><ErrorLine error={composer.error} /></div>{/if}
</div>

<style>
  .review-chief-error{padding-top:var(--space-2);color:var(--text-faint);font-size:var(--type-sm);line-height:1.5}
</style>
