<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { getContext, untrack } from "svelte";
  import type { ConnectionCardRowBody } from "../../../../server/shared/conversationView";
  import { FILE_ACCEPTED } from "../../../../server/shared/message_replies";
  import { USER_PERMISSION } from "../../../../server/tickets/logic/status_presentation";
  import { NOT_DONE_UNREACHABLE, reachRegularStaff } from "../../lib/connectionSign";
  import { answerCard, connectService, retryCardDelivery, signInAgain, undoChange, type CardAnswer } from "../../lib/connections/connect";
  import { cardAnswers } from "../../lib/conversation/connectionCard";
  import { CREDENTIAL_REQUEST_READ_ONLY } from "../../lib/conversation/credentialRequest.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import AskOptionContent from "../conversation/AskOptionContent.svelte";
  import ConversationItem from "../conversation/items/ConversationItem.svelte";
  import AskShell from "../conversation/AskShell.svelte";
  import CardRow from "./CardRow.svelte";
  import CardDelivery, { undeliveredWord } from "./CardDelivery.svelte";
  import CloudSetupCard from "../cloud/CloudSetupCard.svelte";
  import ConnectionRequest from "./ConnectionRequest.svelte";
  import NeedCard from "./NeedCard.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* One card of a connected service, in the chat, or in Review. */
  let { card: saved, inReview = false, alsoWaiting = [], onPage = false, onanswer }: {
    card: ConnectionCardRowBody;
    inReview?: boolean;
    /** The others who wait for the same sign-in. */
    alsoWaiting?: string[];
    /** It stands on the page of a Ticket, not in a chat. */
    onPage?: boolean;
    /** The owner answers or connects. The queue can drop the card before the answer comes back. */
    onanswer?: () => void;
  } = $props();
  const inChat = $derived(!inReview && !onPage);
  const paneReadOnly = getContext<(() => boolean) | undefined>(CREDENTIAL_REQUEST_READ_ONLY);
  const readOnly = $derived(paneReadOnly?.() ?? false);
  /** The answer of the home to a press, until the conversation brings the same or a newer one. */
  let pressed = $state.raw<ConnectionCardRowBody | null>(null);
  let before = untrack(() => saved);
  $effect.pre(() => { if (saved !== before) { before = saved; pressed = null; } });
  const body = $derived(pressed ?? saved);
  const card = $derived(body.card);
  const words = $derived(body.words);
  const hasService = $derived(card.type !== "cloud_setup" && card.type !== "command" && card.type !== "subagent_ask");
  const waiting = $derived(body.state === "pending");
  const answers = $derived(cardAnswers(body));
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: card.type === "sign_in" && waiting && !readOnly }));
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function act(send: (cardId: string) => Promise<ConnectionCardRowBody>): Promise<void> {
    if (busy) return;
    const { card_id } = body;
    busy = true;
    error = null;
    try {
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      // An answer that waited goes only to the card that it was pressed on.
      if (body.card_id !== card_id) return;
      const next = await send(card_id);
      if (body.card_id === card_id) pressed = next;
    } catch (problem) {
      error = connectionProblem(problem);
    } finally {
      busy = false;
    }
  }
  const answer = (value: CardAnswer) => void act(cardId => { onanswer?.(); return answerCard(cardId, value); });
  const retry = () => void act(retryCardDelivery);
  function connect(): void {
    if (card.type !== "sign_in") return;
    onanswer?.();
    const account = accounts.data?.accounts.find(item => item.account_id === card.account_id);
    if (account) signInAgain(account);
    else connectService({ service: card.service, name: card.service_name });
  }

  let root = $state<HTMLElement>();
  /** The number keys answer one card: the first one on screen, and never while the message box has an ask of its own. */
  function keydown(event: KeyboardEvent): void {
    if (inReview || readOnly || !waiting || busy || !root || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
    const picked = answers[Number(event.key) - 1];
    if (!picked || document.querySelector("[data-conversation-ask], dialog[open]")) return;
    const onScreen = [...document.querySelectorAll("[data-connection-ask]")].find(item => {
      if (item.closest("[inert]")) return false;
      const { top, bottom } = item.getBoundingClientRect();
      return top >= 0 && bottom <= window.innerHeight;
    });
    if (onScreen !== root) return;
    event.preventDefault();
    answer(picked.value);
  }
</script>

<svelte:window onkeydown={keydown} />

{#snippet icon()}{#if card.type !== "cloud_setup" && card.type !== "command" && card.type !== "subagent_ask"}<ServiceIcon service={card.service} name={card.service_name} />{/if}{/snippet}

{#snippet outcome()}
  <CardDelivery delivery={body.delivery} {readOnly} {busy} onRetry={retry} />
  {#if error}<p class="problem" role="alert">{error}</p>{/if}
{/snippet}
{#snippet settledRequest()}
  <div class="cv-item-form"><p class="asked">{words.title}</p><ConnectionRequest {body} settled={words.settled} bare />{@render outcome()}</div>
{/snippet}
{#snippet permissionChange()}
  <div class="cv-item-form">
    <span>{words.detail}</span>
    {#if error}<span class="problem" role="alert">{error}</span>{/if}
    {#if body.state === "changed" && !readOnly}<div class="undo"><Button disabled={busy} onclick={() => void act(undoChange)}>{busy ? "Undoing…" : "Undo"}</Button></div>{/if}
  </div>
{/snippet}
{#snippet question()}
    <div bind:this={root} data-connection-ask>
      <AskShell framed={!inChat} kind="permission" eyebrow={USER_PERMISSION} title={words.title} description={words.line} aria-label="Permission ask">
        <ConnectionRequest {body} />
        {#if !readOnly}
          <div class="cv-ask-rows" class:apart={card.type === "action" || card.type === "command" || card.type === "subagent_ask"} role="group" aria-label="Answers">
            {#each answers as { value, label }, index (value)}
              <button type="button" class="cv-ask-row" class:decline={value === "decline"} data-connection-answer={value} aria-keyshortcuts={String(index + 1)} disabled={busy} onclick={() => answer(value)}>
                <AskOptionContent {label} digit={index + 1} keyTag="kbd" />
              </button>
            {/each}
          </div>
        {/if}
        {#if error}<p class="problem" role="alert">{error}</p>{/if}
      </AskShell>
    </div>
{/snippet}

<div class="connection-card" data-conversation-row="connection_card" data-connection-card={body.card_id} data-connection-card-state={body.state}>
  {#if card.type === "sign_in"}
    <NeedCard {inChat} {icon} label={words.title} name={words.line ?? ""} reason={card.reason} {alsoWaiting} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      action={{ label: "Connect", press: connect }} onDecline={() => answer("decline")} onRetry={retry} />
  {:else if card.type === "cloud_setup"}
    <CloudSetupCard {inChat} task={card.ticket_title} agent={card.backend_key} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      {onanswer} onDecline={() => answer("decline")} onRetry={retry} />
  {:else if card.type === "permission_change"}
    <ConversationItem mark={icon} label={words.title} preview={words.settled ?? words.line} details={permissionChange} />
  {:else if words.settled === FILE_ACCEPTED}
    <CardRow {icon} label={words.settled}>{@render settledRequest()}</CardRow>
  {:else if words.settled !== null && inChat}
    <ConversationItem icon="shield" mark={hasService ? icon : undefined} label={words.settled} preview={words.title} ended={undeliveredWord(body.delivery)} failed={body.delivery?.status === "refused"} details={settledRequest} />
  {:else if words.settled !== null}
    <ConnectionRequest {body} settled={words.settled} />
    {@render outcome()}
  {:else if inReview}
    <section class="review-ask page-card-inset" data-review-ask="permission">
      <h2>Permission</h2>
      <p class="lead">{words.title}</p>
      {#if words.line}<p class="line">{words.line}</p>{/if}
      <div class="request"><ConnectionRequest {body} /></div>
      {#if error}<p class="problem" role="alert">{error}</p>{/if}
      <div class="actions" data-deck-still>{#each answers as { value, label } (value)}<Button data-review-ask-option={value} disabled={busy} onclick={() => answer(value)}>{label}</Button>{/each}</div>
    </section>
  {:else if inChat}
    <ConversationItem icon="shield" status="waiting" label={USER_PERMISSION} preview={words.title} details={question} />
  {:else}{@render question()}
  {/if}
</div>

<style>
  .connection-card { min-width:0; }
  /* The closed line above it says the same words. */
  :global(.cv-item) [data-connection-ask] :global(.cv-ask-eyebrow) { display:none; }
  .asked { margin:0 0 var(--cv-s2); }
  .undo { display:flex; justify-content:flex-end; }
  .problem { margin:var(--cv-s2) 0 0; color:var(--cv-danger); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); }
  .apart { margin-block-start:var(--cv-s4); }
  .decline :global(.cv-ask-label) { color:var(--cv-failure-ink); }
  [data-connection-ask] :global(.cv-ask-body) { padding-bottom:20px; }
  /* The card that ReviewAskCard.svelte draws for the ask of an agent program. */
  .review-ask { border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); }
  .review-ask h2 { margin:0; color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; }
  .lead { margin:var(--space-2) 0 0; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); overflow-wrap:anywhere; }
  .line { margin:var(--space-1) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
  .request { margin-top:var(--space-3); }
  /* Open, it has a box, and the box keeps to the edge of the card. Closed, its icon does. */
  .request :global(.card-row.open) { margin-inline:0; }
  .actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
</style>
