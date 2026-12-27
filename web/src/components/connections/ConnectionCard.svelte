<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { getContext, untrack } from "svelte";
  import type { ConnectionCardRowBody } from "../../../../server/shared/conversationView";
  import { USER_PERMISSION } from "../../../../server/tickets/logic/status_presentation";
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../../lib/connectionSign";
  import { answerCard, connectService, retryCardDelivery, signInAgain, undoChange, type CardAnswer } from "../../lib/connections/connect";
  import { cardAnswers } from "../../lib/conversation/connectionCard";
  import { CREDENTIAL_REQUEST_READ_ONLY } from "../../lib/conversation/credentialRequest.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import AskOptionContent from "../conversation/AskOptionContent.svelte";
  import AskShell from "../conversation/AskShell.svelte";
  import CardDelivery from "./CardDelivery.svelte";
  import CloudSetupCard from "../cloud/CloudSetupCard.svelte";
  import CardRow from "./CardRow.svelte";
  import ConnectionRequest from "./ConnectionRequest.svelte";
  import NeedCard from "./NeedCard.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* One card of a connected service, in the chat, or in Review with `requester`. */
  let { card: saved, requester = null, alsoWaiting = [], onanswer }: {
    card: ConnectionCardRowBody;
    requester?: string | null;
    /** The others who wait for the same sign-in. */
    alsoWaiting?: string[];
    /** The owner answers or connects. The queue can drop the card before the answer comes back. */
    onanswer?: () => void;
  } = $props();
  const inReview = $derived(requester !== null);
  const paneReadOnly = getContext<(() => boolean) | undefined>(CREDENTIAL_REQUEST_READ_ONLY);
  const readOnly = $derived(paneReadOnly?.() ?? false);
  /** The answer of the home to a press, until the conversation brings the same or a newer one. */
  let pressed = $state.raw<ConnectionCardRowBody | null>(null);
  let before = untrack(() => saved);
  $effect.pre(() => { if (saved !== before) { before = saved; pressed = null; } });
  const body = $derived(pressed ?? saved);
  const card = $derived(body.card);
  const words = $derived(body.words);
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
      await reachPanels(NOT_DONE_UNREACHABLE);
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

<div class="connection-card" data-conversation-row="connection_card" data-connection-card={body.card_id} data-connection-card-state={body.state}>
  {#if card.type === "sign_in"}
    <NeedCard {icon} label={words.title} name={words.line ?? ""} reason={card.reason} {requester} {alsoWaiting} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      action={{ label: "Connect", press: connect }} onDecline={() => answer("decline")} onRetry={retry} />
  {:else if card.type === "cloud_setup"}
    <CloudSetupCard task={card.ticket_title} agent={card.backend_key} {requester} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      {onanswer} onDecline={() => answer("decline")} onRetry={retry} />
  {:else if card.type === "permission_change"}
    <CardRow {icon} label={words.title} preview={words.settled ?? words.line}>
      <span>{words.detail}</span>
      {#if error}<span class="problem" role="alert">{error}</span>{/if}
      {#if body.state === "changed" && !readOnly}<div class="undo"><Button disabled={busy} onclick={() => void act(undoChange)}>{busy ? "Undoing…" : "Undo"}</Button></div>{/if}
    </CardRow>
  {:else if words.settled !== null}
    <ConnectionRequest {body} settled={words.settled} />
    <CardDelivery delivery={body.delivery} {readOnly} {busy} onRetry={retry} />
    {#if error}<p class="problem" role="alert">{error}</p>{/if}
  {:else if inReview}
    <section class="review-ask" data-review-ask="permission">
      <h2>Permission</h2>
      <p class="lead">{words.title}</p>
      {#if words.line}<p class="line">{words.line}</p>{/if}
      <div class="request"><ConnectionRequest {body} /></div>
      {#if error}<p class="problem" role="alert">{error}</p>{/if}
      <div class="actions">{#each answers as { value, label } (value)}<Button data-review-ask-option={value} disabled={busy} onclick={() => answer(value)}>{label}</Button>{/each}</div>
    </section>
  {:else}
    <div bind:this={root} data-connection-ask>
      <AskShell kind="permission" eyebrow={USER_PERMISSION} title={words.title} description={words.line} aria-label="Permission ask">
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
  {/if}
</div>

<style>
  .connection-card { min-width:0; }
  .undo { display:flex; justify-content:flex-end; }
  .problem { margin:var(--cv-s2) 0 0; color:var(--cv-danger); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); }
  .apart { margin-block-start:var(--cv-s4); }
  .decline :global(.cv-ask-label) { color:var(--cv-failure-ink); }
  [data-connection-ask] :global(.cv-ask-body) { padding-bottom:20px; }
  /* The card that ReviewAskCard.svelte draws for the ask of an agent program. */
  .review-ask { padding:var(--page-card-pad); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); }
  .review-ask h2 { margin:0; color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; }
  .lead { margin:var(--space-2) 0 0; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); overflow-wrap:anywhere; }
  .line { margin:var(--space-1) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
  .request { margin-top:var(--space-3); }
  .actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
</style>
