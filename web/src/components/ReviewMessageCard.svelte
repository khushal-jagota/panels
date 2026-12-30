<script lang="ts">
  import { isPastUnreachable, shownConnection } from "../lib/connectionSign";
  import Button from "./Button.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import { onMount, setContext, untrack, type Snippet } from 'svelte';
  import { chatAnswersOwner, type ChatAnswersOwner } from '../lib/chatPages/chatPage';
  import type { ReviewMessageItem } from '../lib/types';
  import { queryClient } from '../lib/queryClient';
  import { queries } from '../lib/queryCatalogue';
  import { reviewMessages } from '../lib/review/prepare';
  import { messageContentOf, type OwnerMessage } from '../lib/conversation/wire';
  import ReviewReplyInput from './ReviewReplyInput.svelte';
  import ReviewSentLine from './ReviewSentLine.svelte';
  import { reviewReplyComposer } from '../lib/review/replyComposer.svelte';
  import { draftStorageKey } from '../lib/review/messages';
  import { reviewConversationHref } from '../lib/review/itemHref';
  import { messageDraftKey } from '../lib/conversation/composerDraft';
  import { lateDraftKey } from '../lib/outbox/drafts';
  import MessagePieces from './conversation/MessagePieces.svelte';
  import SkeletonRegion from './SkeletonRegion.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import ReviewEndedLine from './ReviewEndedLine.svelte';
  import { replyAnswers } from "../lib/replyAnswers.svelte";
  import { answeredFromHere } from '../lib/sendAnswers';
  import type { EndedPart } from '../lib/review/endedPart';

  let { item, late=false, sharesDraft, earlierWaits, onResolved, onBusy, onDraft, onShown, kept=false, decisionActions, embedded=false, replyOnly=false, ended }: {
    ended?:EndedPart;
    decisionActions?:Snippet;
    embedded?:boolean;
    replyOnly?:boolean;
    /** One message. */
    item:ReviewMessageItem;
    /** It came in while the page was open. */
    late?:boolean;
    /** The reply box holds the owner's own draft for this conversation. */
    sharesDraft:boolean;
    /** The server moves its read mark over every earlier message, so a reply here holds it back. */
    earlierWaits:boolean;
    onDraft?: (active: boolean) => void;
    /** The card shows the message. */
    onShown?:(partId:string)=>void;
    /** It was read on its own page. The unread list no longer has it. */
    kept?:boolean;
    /** Whether the server already has the message as read. */
    onResolved:(serverHas:boolean)=>void;
    onBusy?:(busy:boolean,partId:string)=>void;
  } = $props();
  // The route keys this component by its message, never by changing attention facts.
  const { id: partId, conversation_id: conversationId, sequence } = untrack(() => item);
  const owner = untrack(() => ({ kind: item.owner_kind, id: item.owner_kind === 'chief' ? 'chief' : item.owner_id }));
  setContext<ChatAnswersOwner>(chatAnswersOwner, () => owner);
  const answers = $derived(replyAnswers(conversationId, sequence));
  const shares = untrack(() => sharesDraft);
  const draftId = shares ? conversationId : `${conversationId}:${sequence}`;
  const composer = reviewReplyComposer({
    draftKey: draftStorageKey(draftId),
    attachmentDraftId: draftId,
    owner,
    ...(shares ? {} : { textKey: lateDraftKey(messageDraftKey(owner), sequence) }),
    destination: () => conversationId,
    legacyConversationId: conversationId
  });
  let cardLoaded = $state(false);
  let loaded = $derived(replyOnly || cardLoaded);
  let message = $state.raw<OwnerMessage | null>(null);
  /** It stays true when the ledger lets the sent answers go. */
  let answeredHere = $state(false);
  $effect(() => { if (ended && answeredFromHere(owner, { conversationId, sequence })) answeredHere = true; });
  /** The server no longer waits for it. */
  let finishedBefore = $state(false);
  let error = $state<unknown>(null);
  const pending = $derived(!loaded && !error);
  // A Mark read that Regular Staff was out of reach for does not hide a later problem once that drop is over.
  const shownProblem = $derived([error, composer.error].find(problem => problem && !isPastUnreachable(problem, $shownConnection)) ?? null);
  let leaving = $state(false);
  let destroyed = false;
  let root = $state<HTMLElement>();
  let reply = $state<ReviewReplyInput>();
  const hasDraft = $derived(composer.work.waitsAfter([]));
  $effect(() => {
    if (replyOnly) return;
    onDraft?.(hasDraft);
    return () => onDraft?.(false);
  });
  let busy = $derived(composer.submitting);
  let intakeBusy = $derived(composer.intakeBusy);
  $effect(() => {
    const active = busy || intakeBusy || composer.recording;
    untrack(() => onBusy?.(active, partId));
  });
  $effect(() => {
    if (!loaded) return;
    const { through, finished = [] } = composer.accepted ?? {};
    const finishedAtHome = finished.includes(sequence) || through !== undefined && through >= sequence;
    // The next message can share the box, and with it the receipt of the reply to an earlier one.
    const accepted = finishedAtHome || through !== undefined && through > 0 && !shares;
    if (!accepted && !finishedBefore || !composer.ready || busy || answers.text || hasDraft || composer.hasUnsettled) return;
    resolve(finishedBefore || finishedAtHome);
  });

  // An empty box keeps its height, so nothing above it moves. One with words can still be sent.
  const replyStays = $derived(ended ? untrack(() => composer.hasDraft) : true);

  async function load(): Promise<void> {
    error = null;
    try {
      const messages = kept
        ? (await queryClient.fetchQuery(queries.unansweredMessages(conversationId, sequence))).body.messages
        : (await queryClient.fetchQuery(reviewMessages(item))).messages;
      if (destroyed) return;
      message = messages.find((each) => each.sequence === sequence) ?? null;
      // The route takes a kept message away itself.
      if (!message && kept) return;
      finishedBefore = !message;
      cardLoaded = true;
      if (message) onShown?.(partId);
    } catch (problem) { if (!destroyed) error = problem; }
  }

  onMount(() => {
    const unmount = composer.mount();
    if (!replyOnly) void load();
    return () => { destroyed = true; unmount(); if (!composer.submitting && !composer.intakeBusy) onBusy?.(false, partId); };
  });

  function resolve(serverHas: boolean): void {
    if (destroyed || leaving || root?.closest('[inert]')) return;
    leaving = true;
    onResolved(serverHas);
  }

  function markRead(): void {
    if (busy || leaving || !loaded || hasDraft) return;
    leaving = true;
    onResolved(false);
  }
</script>

  {#snippet ownActions()}
    {#if embedded}<div class="review-ticket-decision-line review-ticket-decision-line--inline">
      <Button variant="ghost" data-open-conversation {...shortcutAttributes("openTicket")} href={reviewConversationHref(item)} aria-disabled={busy} onclick={(event: MouseEvent)=>{if(busy)event.preventDefault();}}>Open conversation</Button>
    </div>{/if}
    {@render decisionActions?.()}
  {/snippet}

<!-- A discarded render takes its hold with it, even if its read never finishes. -->
{#if pending && !replyOnly}
  <SkeletonRegion shape="block" loadingText="Loading messages..." />
  <div class="review-read-row"><div class="review-card-utilities">{@render ownActions()}</div></div>
{/if}
<div bind:this={root} hidden={pending} data-review-card data-review-item-type="message" data-artifact-origin={partId} data-conversation-id={conversationId} data-message-identity={partId} data-review-leaving={leaving} data-review-loaded={loaded}>
    {#if loaded}
      <div class="review-message-card" class:page-card-inset={!replyOnly} class:review-message-card--reply-only={replyOnly}>
        {#if !replyOnly}{#if late}<h2 data-review-new-message>New message</h2>{/if}
          {#if message}<div class="review-message-run" data-review-message-sequence={sequence}><MessagePieces content={messageContentOf(message)} {conversationId} pages={{ sequence, review: composer.work, places: message.pages ?? [], answered: place => message?.answered_pages?.includes(place) ?? false }}/></div>{/if}
        {/if}
        <ReviewSentLine {composer} />
        <div style:visibility={replyStays ? undefined : 'hidden'}>
        <ReviewReplyInput {answers} bind:this={reply} textKey={composer.textKey} uploadDestination={composer.uploadDestination}
          bind:text={composer.text}
          bind:intakeBusy={composer.intakeBusy} bind:voiceActive={composer.recording} attachmentDisabled={!composer.attachmentReady}
          sendDisabled={!composer.ready}
          sending={composer.sending} note={composer.returnedNote ?? (replyOnly ? composer.heldNote : undefined)} onSend={() => composer.send(earlierWaits ? 0 : sequence, [sequence], answers)} onError={problem => composer.error = problem}/></div>
        {#if ended}<ReviewEndedLine words={answeredHere ? "You answered this." : "You read this on another device."} {ended} />{:else}
        <div class="review-read-row" data-decision-row><div class="review-card-utilities">{@render ownActions()}</div><Button variant="ghost" class="review-card-main" data-review-mark-read {...shortcutAttributes("approve", "Mark read")} disabled={busy || intakeBusy || hasDraft} onclick={markRead}>Mark read</Button></div>{/if}
        {#if shownProblem}<ErrorLine error={shownProblem}/>{/if}
      </div>
    {:else if error}<ErrorLine {error}/><div class="review-read-row"><div class="review-card-utilities">{@render ownActions()}</div><Button variant="secondary" class="review-card-main" onclick={()=>void load()}>Retry</Button></div>{/if}
</div>

<style>
  .review-card-utilities{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:var(--space-2);min-width:0}
  .review-card-utilities :global(.review-ticket-decision-line){flex-wrap:wrap;justify-content:flex-end}
  .review-read-row:has(:global(.review-card-main)) .review-card-utilities{margin-right:calc(var(--space-4) - var(--space-2))}
  .review-message-card{background:var(--surface-2);box-shadow:var(--page-card-lift);border-radius:var(--radius-lg)}
  .review-message-card--reply-only{background:none;box-shadow:none;border-radius:0}
  .review-message-card--reply-only :global(.review-reply){margin-top:0}
  h2{margin:0 0 var(--space-2);color:var(--tone-secondary);font-size:var(--type-small);font-weight:var(--weight-small);line-height:18px;letter-spacing:0}
  .review-message-run{font-family:var(--font-ui);font-size:var(--type-md);line-height:1.68}
  .review-message-run :global(.message-parts){gap:var(--space-2)}
  .review-read-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-3)}
  /* These buttons show no box, so their words end at the edge. */
  .page-card-inset > .review-read-row:last-child{margin-right:calc(-1 * var(--button-pad-x));margin-bottom:calc(-1 * var(--button-pad-x))}
  /* The one that Enter does wears the blue of a decision. */
  .review-read-row[data-decision-row] :global(.button:focus:not(:disabled)),.review-read-row :global([data-review-mark-read]:hover:not(:disabled)){background:var(--control-decision-fill-hover);color:var(--control-lit-ink);outline:0}
  .review-read-row :global(.review-card-main.button){height:auto;min-height:37px;line-height:1.6}
</style>
