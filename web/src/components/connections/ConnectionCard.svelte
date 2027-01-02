<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { getContext, untrack } from "svelte";
  import type { ConnectionCardRowBody } from "../../../../server/shared/conversationView";
  import { NOT_DONE_UNREACHABLE, reachRegularStaff } from "../../lib/connectionSign";
  import { answerCard, connectService, retryCardDelivery, signInAgain, undoChange, type CardAnswer } from "../../lib/connections/connect";
  import { cardAnswers } from "../../lib/conversation/connectionCard";
  import { CREDENTIAL_REQUEST_READ_ONLY } from "../../lib/conversation/credentialRequest.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { connectionProblem } from "../../lib/connections/problem";
  import PermissionCard from "../PermissionCard.svelte";
  import PermissionAnswers from "../PermissionAnswers.svelte";
  import { personal_reply } from "../../../../server/shared/message_replies";
  import { cardParts } from "../../../../server/shared/connection_answers";
  import Button from "../Button.svelte";
  import CardDelivery from "./CardDelivery.svelte";
  import CloudSetupCard from "../cloud/CloudSetupCard.svelte";
  import ConnectionRequest from "./ConnectionRequest.svelte";
  import NeedCard from "./NeedCard.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* One card of a connected service, in the chat, or in Review. */
  let { card: saved, inReview = false, alsoWaiting = [], onanswer }: {
    card: ConnectionCardRowBody;
    inReview?: boolean;
    /** The others who wait for the same sign-in. */
    alsoWaiting?: string[];
    /** It stands on the page of a Ticket, not in a chat. */
    onPage?: boolean;
    /** The owner answers or connects. The queue can drop the card before the answer comes back. */
    onanswer?: () => void;
  } = $props();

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


  const parts = $derived(card.type === "action" ? cardParts(card) : words.parts ?? cardParts(card));
  const reply = $derived(card.type === "action" && personal_reply(card) ? JSON.parse(card.input) as Record<string,string> : null);
  const failure = $derived(card.type === "action" && card.outcome === "failed");
  const choices = $derived(answers.map(({value,label}) => ({
    value, label, kind: value === "decline" ? "decline" as const : value === "always" || value === "everything" ? "more" as const : "main" as const
  })));
</script>

{#snippet request()}
  <ConnectionRequest {parts} {reply} {card} />
{/snippet}
{#snippet actions()}
  {#if card.type === "permission_change"}
    <Button disabled={busy} onclick={() => void act(undoChange)}>{busy ? "Undoing…" : "Undo"}</Button>
  {:else}
    <PermissionAnswers {choices} connection review={inReview} disabled={busy} onanswer={value => answer(value as CardAnswer)} />
  {/if}
{/snippet}
{#snippet delivery()}
  <CardDelivery delivery={body.delivery} {readOnly} {busy} onRetry={retry} />
{/snippet}
{#snippet icon()}{#if card.type !== "cloud_setup" && card.type !== "command" && card.type !== "subagent_ask"}<ServiceIcon service={card.service} name={card.service_name} size={words.settled ? 16 : 22} />{/if}{/snippet}

<div class="connection-card" data-conversation-row="connection_card" data-connection-card={body.card_id} data-connection-card-state={body.state}>
  {#if card.type === "sign_in"}
    <NeedCard {icon} label={words.title} reason={words.line} {alsoWaiting} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      action={{ label: "Connect", press: connect }} onDecline={() => answer("decline")} onRetry={retry} />
  {:else if card.type === "cloud_setup"}
    <CloudSetupCard task={card.ticket_title} agent={card.account_id ?? card.backend_key} settled={words.settled} delivery={body.delivery} {readOnly} {busy} {error}
      {onanswer} onDecline={() => answer("decline")} onRetry={retry} />
  {:else}
    <PermissionCard title={words.title} subtitle={words.line}
      data-connection-ask={waiting || undefined} data-review-ask={inReview ? "permission" : undefined}
      icon={card.type === "command" || card.type === "subagent_ask" ? undefined : icon}
      request={parts.length || reply ? request : undefined}
      result={words.settled} failed={failure}
      aside={body.delivery ? delivery : undefined}
      actions={!readOnly && (waiting || body.state === "changed") ? actions : undefined}>
      {#if failure && !reply && words.detail}<p role="alert">{words.detail}</p>{/if}
      {#if error}<p role="alert">{error}</p>{/if}
    </PermissionCard>
  {/if}
</div>
<style>
  .connection-card { min-width:0; }
  p { margin:8px 0 0; color:var(--cv-danger); }
</style>
