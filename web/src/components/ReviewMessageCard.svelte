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
  import { reviewMessageHref, draftStorageKey } from '../lib/review/messages';
  import type { MessageRun } from '../lib/review/arrivals';
  import { messageDraftKey } from '../lib/conversation/composerDraft';
  import { lateDraftKey } from '../lib/outbox/drafts';
  import MessagePieces from './conversation/MessagePieces.svelte';
  import SkeletonRegion from './SkeletonRegion.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import ReviewEndedLine from './ReviewEndedLine.svelte';
  import type { EndedPart } from '../lib/review/endedPart';

  let { item, partId, run, replyReadsThrough, onResolved, onBusy, onShown, keptFrom, decisionActions, embedded=false, replyOnly=false, ended }: {
    ended?:EndedPart;
    decisionActions?:Snippet;
    embedded?:boolean;
    replyOnly?:boolean;
    partId:string;
    /** The messages that this card shows. The bar reads nothing itself, so Mark read and a reply
     *  from under a file never cover a message the card did not show. */
    run:MessageRun;
    /** What a reply marks as read. An open card above holds it back. */
    replyReadsThrough:number;
    /** The card reports the newest and the first message it shows. */
    onShown?:(through:number, first:number|null)=>void;
    /** The first message to show, when it was read on its own page. The unread list no longer has it. */
    keptFrom?:number;
    item:ReviewMessageItem;
    /** What the server already has as read, or null after Mark read. */
    onResolved:(serverHas:number|null)=>void;
    onBusy?:(busy:boolean,partId:string)=>void;
  } = $props();
  // The route keys this component by its run, never by changing attention facts.
  const conversationId = untrack(() => item.conversation_id);
  const { after } = untrack(() => run);
  const busyId = untrack(() => partId);
  const owner = untrack(() => ({ kind: item.owner_kind, id: item.owner_kind === 'chief' ? 'chief' : item.owner_id }));
  setContext<ChatAnswersOwner>(chatAnswersOwner, () => owner);
  const draftId = after ? `${conversationId}:${after}` : conversationId;
  const composer = reviewReplyComposer({
    draftKey: draftStorageKey(draftId),
    attachmentDraftId: draftId,
    owner,
    ...(after ? { textKey: lateDraftKey(messageDraftKey(owner), after) } : {}),
    destination: () => conversationId,
    legacyConversationId: conversationId
  });
  let cardLoaded = $state(false);
  let loaded = $derived(replyOnly ? run.through !== null : cardLoaded);
  let messages = $state.raw<OwnerMessage[]>([]);
  let error = $state<unknown>(null);
  const pending = $derived(!loaded && !error);
  // A Mark read that Panels was out of reach for does not hide a later problem once that drop is over.
  const shownProblem = $derived([error, composer.error].find(problem => problem && !isPastUnreachable(problem, $shownConnection)) ?? null);
  let leaving = $state(false);
  let destroyed = false;
  let voiceActive = $state(false);
  let root = $state<HTMLElement>();
  let reply = $state<ReviewReplyInput>();
  let busy = $derived(composer.submitting);
  let intakeBusy = $derived(composer.intakeBusy);
  let ownerReadThrough = $state<number | null>(null);
  let through = $derived(run.through ?? messages.at(-1)?.sequence ?? ownerReadThrough ?? 0);
  $effect(() => {
    const active = busy || intakeBusy || voiceActive;
    untrack(() => onBusy?.(active, busyId));
  });
  $effect(() => {
    if (!loaded) return;
    const acceptedThrough = composer.accepted?.through;
    // A replacement card can share the receipt while showing a newer unread message.
    const accepted = acceptedThrough !== undefined && (after > 0 || acceptedThrough >= through);
    const settled = accepted ? acceptedThrough : messages.length === 0 ? ownerReadThrough : null;
    if (settled === null || !composer.ready || busy || intakeBusy || voiceActive || composer.hasDraft || composer.hasUnsettled) return;
    resolve(settled);
  });

  // An empty box keeps its height, so nothing above it moves. One with words can still be sent.
  const replyStays = $derived(ended ? untrack(() => composer.hasDraft) : true);

  const inRun = ({ sequence }: OwnerMessage) => sequence > after && sequence <= (run.through ?? Infinity);

  async function load(): Promise<void> {
    error = null;
    try {
      if (keptFrom !== undefined) {
        const { body } = await queryClient.fetchQuery(queries.unansweredMessages(conversationId, keptFrom));
        // With none left, the route takes the card away.
        if (destroyed || !body.messages.length) return;
        messages = body.messages.filter(inRun);
        cardLoaded = true;
        onShown?.(through, messages[0]?.sequence ?? null);
        return;
      }
      const unread = await queryClient.fetchQuery(reviewMessages(item));
      if (destroyed) return;
      messages = unread.messages.filter(inRun);
      cardLoaded = true;
      ownerReadThrough = unread.owner_read_through_sequence;
      onShown?.(through, messages[0]?.sequence ?? null);
    } catch (problem) { if (!destroyed) error = problem; }
  }

  onMount(() => {
    const unmount = composer.mount();
    if (!replyOnly) void load();
    return () => { destroyed = true; unmount(); if (!composer.submitting && !composer.intakeBusy) onBusy?.(false, busyId); };
  });

  function resolve(serverHas: number): void {
    if (destroyed || leaving || root?.closest('[inert]')) return;
    leaving = true;
    onResolved(serverHas);
  }

  function markRead(): void {
    if (busy || leaving || !loaded || !through || voiceActive) return;
    leaving = true;
    onResolved(null);
  }
</script>

  {#snippet ownActions()}
    {#if embedded}<div class="review-ticket-decision-line review-ticket-decision-line--inline">
      <Button variant="ghost" data-open-conversation {...shortcutAttributes("openTicket")} href={reviewMessageHref(item)} aria-disabled={busy} onclick={(event: MouseEvent)=>{if(busy)event.preventDefault();}}>Open conversation</Button>
    </div>{/if}
    {@render decisionActions?.()}
  {/snippet}

<!-- A discarded render takes its hold with it, even if its read never finishes. -->
{#if pending && !replyOnly}
  <SkeletonRegion shape="block" loadingText="Loading messages..." />
  <div class="review-read-row"><div class="review-card-utilities">{@render ownActions()}</div></div>
{/if}
<div bind:this={root} hidden={pending} data-review-card data-review-item-type="message" data-artifact-origin={partId} data-conversation-id={conversationId} data-message-identity={`message:${conversationId}`} data-review-leaving={leaving} data-review-loaded={loaded}>
    {#if loaded}
      <div class="review-message-card" class:review-message-card--reply-only={replyOnly}>
        {#if !replyOnly}{#if run.late}<h2 data-review-new-message>New message</h2>{/if}<div class="review-message-run">
          {#each messages as message (message.sequence)}<div class="review-message-said" data-review-message-sequence={message.sequence}><MessagePieces content={messageContentOf(message)} {conversationId} pages={{ sequence: message.sequence, places: message.pages ?? [], answered: place => message.answered_pages?.includes(place) ?? false }}/></div>{/each}
        </div>{/if}
        <ReviewSentLine {composer} />
        <div style:visibility={replyStays ? undefined : 'hidden'}>
        <ReviewReplyInput bind:this={reply} textKey={composer.textKey} uploadDestination={composer.uploadDestination}
          bind:text={composer.text}
          bind:intakeBusy={composer.intakeBusy} bind:voiceActive attachmentDisabled={!composer.attachmentReady}
          sendDisabled={!composer.ready || !through}
          sending={composer.sending} note={composer.returnedNote ?? (replyOnly ? composer.heldNote : undefined)} onSend={() => composer.send(replyReadsThrough)} onError={problem => composer.error = problem}/></div>
        {#if ended}<ReviewEndedLine words="You read this on another device." {ended} />{:else}
        <div class="review-read-row"><div class="review-card-utilities">{@render ownActions()}</div><Button variant="ghost" class="review-card-main" data-review-mark-read disabled={busy || intakeBusy || !through || voiceActive} onclick={markRead}>Mark read</Button></div>{/if}
        {#if shownProblem}<ErrorLine error={shownProblem}/>{/if}
      </div>
    {:else if error}<ErrorLine {error}/><div class="review-read-row"><div class="review-card-utilities">{@render ownActions()}</div><Button variant="secondary" class="review-card-main" onclick={()=>void load()}>Retry</Button></div>{/if}
</div>

<style>
  .review-card-utilities{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:var(--space-2);min-width:0}
  .review-card-utilities :global(.review-ticket-decision-line){flex-wrap:wrap;justify-content:flex-end}
  .review-read-row:has(:global(.review-card-main)) .review-card-utilities{margin-right:calc(var(--space-4) - var(--space-2))}
  /* The title and recap above a card hold their own distance. */
  :global(.review-page-head + [data-deck-part]) .review-message-card{margin-top:0}
  .review-message-card{margin-top:var(--space-5);padding:var(--space-5);background:var(--surface-2);box-shadow:var(--page-card-lift);border-radius:var(--radius-lg)}
  .review-message-card--reply-only{margin-top:0;padding:0;background:none;box-shadow:none;border-radius:0}
  .review-message-card--reply-only :global(.review-reply){margin-top:0}
  h2{margin:0 0 var(--space-2);color:var(--tone-secondary);font-size:var(--type-small);font-weight:var(--weight-small);line-height:18px;letter-spacing:0}
  .review-message-run{font-family:var(--font-ui);font-size:var(--type-md);line-height:1.68}
  .review-message-said :global(.message-parts){gap:var(--space-2)}
  .review-message-said+.review-message-said{position:relative;margin-top:var(--space-5);padding-top:var(--space-4)}
  .review-message-said+.review-message-said::before{content:"";position:absolute;inset-block-start:0;inset-inline-start:0;inline-size:var(--space-6);border-block-start:var(--border-hairline) solid var(--text-faintest);opacity:.55}
  .review-read-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-3)}
  .review-read-row :global(.review-card-main.button){height:auto;min-height:37px;line-height:1.6}
</style>
