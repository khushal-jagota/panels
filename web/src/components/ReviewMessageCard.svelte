<script lang="ts">
  import "./reviewMessage.css";
  import { isPastUnreachable, shownConnection } from "../lib/connectionSign";
  import { repeatOnReturn } from "../lib/repeatedReads";
  import Button from "./Button.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import { onMount, setContext, untrack, type Snippet } from 'svelte';
  import { chatAnswersOwner, type ChatAnswersOwner } from '../lib/chatPages/chatPage';
  import type { PagePart } from '../lib/review/arrivals';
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
  import { gatherLateDrafts } from '../lib/review/lateDrafts';
  import MessagePieces from './conversation/MessagePieces.svelte';
  import SkeletonRegion from './SkeletonRegion.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import ReviewEndedLine from './ReviewEndedLine.svelte';
  import { replyAnswers } from "../lib/replyAnswers.svelte";
  import { answeredFromHere } from '../lib/sendAnswers';
  import type { EndedPart } from '../lib/review/endedPart';

  let { cardId, parts, late=false, readsThrough, onResolved, onBusy, onDraft, onShown, keptFrom, decisionActions, embedded=false, replyOnly=false, ended }: {
    ended?:EndedPart;
    decisionActions?:Snippet;
    embedded?:boolean;
    replyOnly?:boolean;
    cardId:string;
    /** The messages of one conversation, in their order. */
    parts:readonly PagePart[];
    /** The message came in while the page was open. Its reply box has a draft of its own. */
    late?:boolean;
    /** How far a reply that finishes these messages moves the read mark. */
    readsThrough:(sequences:readonly number[])=>number;
    onDraft?: (active: boolean) => void;
    /** The card shows these messages. */
    onShown?:(partIds:readonly string[])=>void;
    /** The first message that was read on its own page. The unread list no longer has it. */
    keptFrom?:number;
    /** Whether the server already has these messages as read. */
    onResolved:(messages:readonly ReviewMessageItem[],serverHas:boolean)=>void;
    onBusy?:(busy:boolean,cardId:string)=>void;
  } = $props();
  const items = $derived(parts.flatMap(({ message }) => message ?? []));
  const waiting = $derived(parts.flatMap(({ message, ended }) => message && !ended ? [message] : []));
  // The route keys this component by its card, never by changing attention facts.
  const id = untrack(() => cardId);
  const item = untrack(() => items[0]!);
  const { conversation_id: conversationId } = item;
  const owner = untrack(() => ({ kind: item.owner_kind, id: item.owner_kind === 'chief' ? 'chief' : item.owner_id }));
  setContext<ChatAnswersOwner>(chatAnswersOwner, () => owner);
  const answers = $derived(replyAnswers(conversationId, items.map(({ sequence }) => sequence)));
  const ownBox = untrack(() => late);
  const draftId = ownBox ? `${conversationId}:${item.sequence}` : conversationId;
  const composer = reviewReplyComposer({
    draftKey: draftStorageKey(draftId),
    attachmentDraftId: draftId,
    owner,
    ...(ownBox ? { textKey: lateDraftKey(messageDraftKey(owner), item.sequence) } : {}),
    destination: () => conversationId,
    legacyConversationId: conversationId
  });
  let cardLoaded = $state(false);
  let loaded = $derived(replyOnly || cardLoaded);
  let texts = $state.raw<ReadonlyMap<number, OwnerMessage>>(new Map());
  /** The messages that the server no longer waits for, by the read that looked for them. */
  let gone = $state.raw<ReadonlySet<number>>(new Set());
  const shown = $derived(items.flatMap(({ sequence }) => texts.get(sequence) ?? []));
  const unread = $derived(items.filter(({ sequence }) => !texts.has(sequence) && !gone.has(sequence)).map(({ sequence }) => sequence).join());
  /** What a reply and Mark read finish: the messages that this card shows. */
  const finishes = $derived(replyOnly ? waiting : waiting.filter(({ sequence }) => texts.has(sequence)));
  /** It stays true when the ledger lets the sent answers go. */
  let answeredHere = $state(false);
  $effect(() => { if (ended && items.some(({ sequence }) => answeredFromHere(owner, { conversationId, sequence }))) answeredHere = true; });
  /** The server waited for none of them. */
  const finishedBefore = $derived(cardLoaded && !unread && !shown.length);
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
    untrack(() => onBusy?.(active, id));
  });
  $effect(() => {
    if (!loaded) return;
    const { through, finished = [] } = composer.accepted ?? {};
    // The next message can share the box, and with it the receipt of the reply to an earlier one.
    const atHome = ({ sequence }: ReviewMessageItem) => finished.includes(sequence) || composer.finishedByLateBoxes.includes(sequence) || through !== undefined && through >= sequence;
    const accepted = items.some(atHome) && waiting.every(atHome);
    if (!accepted && !finishedBefore || !composer.ready || busy || answers.text || hasDraft || composer.hasUnsettled) return;
    resolve(items, true);
  });
  // A message can join while the reply from its own box is on its way. It leaves with that reply.
  $effect(() => {
    const answered = waiting.filter(({ sequence }) => composer.finishedByLateBoxes.includes(sequence));
    if (loaded && answered.length && answered.length < waiting.length) untrack(() => onResolved(answered, true));
  });
  // What was finished elsewhere before it showed here has nothing to read. The others stay.
  $effect(() => {
    if (!cardLoaded || unread || !shown.length) return;
    const before = items.filter(({ sequence }) => gone.has(sequence));
    if (before.length) untrack(() => onResolved(before, true));
  });

  // An empty box keeps its height, so nothing above it moves. One with words can still be sent.
  const replyStays = $derived(ended ? untrack(() => composer.hasDraft) : true);

  async function load(): Promise<void> {
    error = null;
    const wanted = items, from = keptFrom;
    try {
      const messages = from !== undefined
        ? (await queryClient.fetchQuery(queries.unansweredMessages(conversationId, from))).body.messages
        : (await queryClient.fetchQuery(reviewMessages(wanted.at(-1)!))).messages;
      if (destroyed) return;
      const read = new Map(messages.map((each) => [each.sequence, each]));
      texts = new Map([...texts, ...wanted.flatMap(({ sequence }) => read.has(sequence) ? [[sequence, read.get(sequence)!] as const] : [])]);
      const missing = wanted.filter(({ sequence }) => !texts.has(sequence)).map(({ sequence }) => sequence);
      // The route takes a kept message away itself.
      if (from !== undefined && !shown.length) return;
      gone = new Set([...gone, ...missing]);
      cardLoaded = true;
      onShown?.(wanted.filter(({ sequence }) => texts.has(sequence)).map((each) => each.id));
    } catch (problem) {
      if (destroyed) return;
      error = problem;
      repeatOnReturn(problem, () => { if (!destroyed && unread) void load(); });
    }
  }
  // A message can join the card after it opened.
  $effect(() => { if (!replyOnly && unread) untrack(() => void load()); });

  onMount(() => {
    const unmount = composer.mount();
    return () => { destroyed = true; unmount(); if (ownBox) void gatherLateDrafts(owner, []).catch(() => undefined); if (!composer.submitting && !composer.intakeBusy) onBusy?.(false, id); };
  });

  function resolve(messages: readonly ReviewMessageItem[], serverHas: boolean): void {
    if (destroyed || leaving || root?.closest('[inert]')) return;
    leaving = true;
    onResolved(messages, serverHas);
  }

  function markRead(): void {
    if (busy || leaving || !loaded || hasDraft || !finishes.length) return;
    // A message that did not load yet still waits after this.
    if (finishes.length === waiting.length) leaving = true;
    onResolved(finishes, false);
  }
  const sendsTo = $derived(finishes.map(({ sequence }) => sequence));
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
  <div class="review-read-row" data-deck-still><div class="review-card-utilities">{@render ownActions()}</div></div>
{/if}
<div bind:this={root} hidden={pending} data-review-card data-review-item-type="message" data-artifact-origin={item.id} data-conversation-id={conversationId} data-review-leaving={leaving} data-review-loaded={loaded}>
    {#if loaded}
      <div class="review-message-card" class:page-card-inset={!replyOnly} class:review-message-card--reply-only={replyOnly}>
        {#if !replyOnly}{#if late}<h2 data-review-new-message>New message</h2>{/if}
          {#if shown.length}<div class="review-message-run">
            <!-- A file that opens from a message names it, so its answers go with that message. -->
            {#each shown as message (message.sequence)}<div class="review-message-said" data-review-message-sequence={message.sequence} data-artifact-origin={items.find(({ sequence }) => sequence === message.sequence)?.id}><MessagePieces content={messageContentOf(message)} {conversationId} pages={{ sequence: message.sequence, review: composer.work, places: message.pages ?? [], answered: place => message.answered_pages?.includes(place) ?? false }}/></div>{/each}
          </div>{/if}
        {/if}
        <ReviewSentLine {composer} sequences={ownBox ? [] : items.map(({ sequence }) => sequence)} />
        <div data-deck-still style:visibility={replyStays ? undefined : 'hidden'}>
        <ReviewReplyInput {answers} bind:this={reply} textKey={composer.textKey} uploadDestination={composer.uploadDestination}
          bind:text={composer.text}
          bind:intakeBusy={composer.intakeBusy} bind:voiceActive={composer.recording} attachmentDisabled={!composer.attachmentReady}
          sendDisabled={!composer.ready}
          sending={composer.sending} note={composer.returnedNote ?? (replyOnly ? composer.heldNote : undefined)} onSend={() => composer.send(readsThrough(sendsTo), sendsTo, answers)} onError={problem => composer.error = problem}/></div>
        {#if ended}<ReviewEndedLine words={answeredHere ? "You answered this." : "You read this on another device."} {ended} />{:else}
        <div class="review-read-row" data-deck-still data-decision-row><div class="review-card-utilities">{@render ownActions()}</div><Button variant="ghost" class="review-card-main" data-review-mark-read {...shortcutAttributes("approve", "Mark read")} disabled={busy || intakeBusy || hasDraft} onclick={markRead}>Mark read</Button></div>{/if}
        {#if shownProblem}<ErrorLine error={shownProblem}/>{/if}
      </div>
    {:else if error}<ErrorLine {error}/><div class="review-read-row" data-deck-still><div class="review-card-utilities">{@render ownActions()}</div><Button variant="secondary" class="review-card-main" onclick={()=>void load()}>Retry</Button></div>{/if}
</div>

<style>
  .review-card-utilities{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:var(--space-2);min-width:0}
  .review-card-utilities :global(.review-ticket-decision-line){flex-wrap:wrap;justify-content:flex-end}
  .review-read-row:has(:global(.review-card-main)) .review-card-utilities{margin-right:calc(var(--space-4) - var(--space-2))}
  .review-message-card--reply-only{background:none;box-shadow:none;border-radius:0}
  .review-message-card--reply-only :global(.review-reply){margin-top:0}
  .review-message-said+.review-message-said{position:relative;margin-top:var(--space-5);padding-top:var(--space-4)}
  .review-message-said+.review-message-said::before{content:"";position:absolute;inset-block-start:0;inset-inline-start:0;inline-size:var(--space-6);border-block-start:var(--border-hairline) solid var(--text-faintest);opacity:.55}
  h2{margin:0 0 var(--space-2);color:var(--tone-secondary);font-size:var(--type-small);font-weight:var(--weight-small);line-height:18px;letter-spacing:0}
  .review-read-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-3)}
  /* These buttons show no box, so their words end at the edge. */
  .page-card-inset > .review-read-row:last-child{margin-right:calc(-1 * var(--button-pad-x));margin-bottom:calc(-1 * var(--button-pad-x))}
  /* The one that Enter does wears the blue of a decision. */
  .review-read-row[data-decision-row] :global(.button:focus:not(:disabled)),.review-read-row :global([data-review-mark-read]:hover:not(:disabled)){background:var(--control-decision-fill-hover);color:var(--control-lit-ink);outline:0}
  .review-read-row :global(.review-card-main.button){height:auto;min-height:37px;line-height:1.6}
</style>
