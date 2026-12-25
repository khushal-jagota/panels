<script lang="ts">
  /* A Worker or a command whose step errored: one red line, in the ErrorLine look. Pressed, it opens in
     place into the same red surface: what happened, and Cancel and the button that
     tries again. */
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "./Button.svelte";
  import ProblemLine from "./ProblemLine.svelte";
  import ChoiceMenu from "./ChoiceMenu.svelte";
  import { accountCards, accountDetail, chosenAccountId } from "../lib/conversation/accountCards";
  import { removedAccount } from "../lib/agentAccounts";
  import { jsonQuery, queries } from "../lib/queryCatalogue";
  import type { ConversationView } from "../lib/conversation/wire";
  import ConnectGitHubLink from "./connections/ConnectGitHubLink.svelte";
  import { machineName } from "../lib/ticketMachines";
  import { readKnownMachines } from "../lib/machines/knownMachines.svelte";
  import { isCommandStage } from "../lib/lifecycle";
  import { errorMessage } from "../lib/ui";
  import { commandErrorWords, workerErrorWords, type RestartRequest } from "../lib/workerError";
  import type { WorkerRestart } from "../lib/workerRestart.svelte";
  import type { ValidWorkspaceTicket } from "../lib/ticketWorkspace/contracts";

  let { ticket, restart }: { ticket: ValidWorkspaceTicket; restart: WorkerRestart } = $props();
  const machines = readKnownMachines();
  const words = $derived(ticket.worker_error_reason
    ? isCommandStage(ticket) ? commandErrorWords(ticket.worker_error_reason) : workerErrorWords(ticket.worker_error_reason, ticket.unresolved_decision_feedback ?? [], machineName(ticket.locale, ticket.machine_id, machines.list), ticket.worker_error_detail)
    : null);
  let open = $state(false);
  const choosesAccount = $derived(open && !!ticket.worker_error_reason && !isCommandStage(ticket));
  const start = createQuery(() => ({ ...queries.ticketConversationStartValues(ticket.id), enabled: choosesAccount }));
  const conversation = createQuery(() => ({
    ...jsonQuery<ConversationView>(["conversation-preview", ticket.conversation_id], `/api/conversation/conversations/${encodeURIComponent(ticket.conversation_id ?? "")}`),
    enabled: choosesAccount && ticket.conversation_id !== null
  }));
  const cards = createQuery(() => ({
    ...queries.ticketBackends(ticket.id, ticket.machine_id, ticket.locale, start.data),
    enabled: choosesAccount && start.data?.workspace_folder !== undefined
  }));
  const accounts = createQuery(() => ({ ...queries.agentAccounts(), enabled: choosesAccount }));
  /** What the task runs on now: its conversation, or before there is one what its start uses. */
  const runs = $derived(ticket.conversation_id === null ? start.data : conversation.data);
  const present = $derived(runs ? chosenAccountId(cards.data ?? [], runs.backend_key, runs.account_id) : null);
  const presentRemoved = $derived(removedAccount(accounts.data, present) !== null);
  const own = $derived(runs ? accountCards(cards.data ?? []).filter(card => card.backend_key === runs.backend_key) : []);
  /** The task cannot start again on its account, so nothing is selected until a person chooses. */
  const mustChoose = $derived(presentRemoved || (words?.choosesAccount === true && own.length > 0 && !own.some(card => card.account_id === present)));
  const options = $derived.by(() => {
    if (!choosesAccount || (own.length < 2 && !mustChoose)) return [];
    return own.map(card => ({
      value: card.account_id,
      label: card.account_name ?? accounts.data?.accounts.find(account => account.account_id === card.account_id)?.name ?? "",
      detail: accountDetail(card), disabled: !card.readiness.selectable
    }));
  });
  let picked = $state<string | null>(null);
  const account = $derived(picked ?? (mustChoose ? "" : present ?? ""));
  $effect(() => { void [ticket.id, present]; picked = null; });
  function restartRequest(request: RestartRequest): RestartRequest {
    const model = runs?.model ?? start.data?.model;
    if (!options.length || !runs || !model || account === "" || account === present) return request;
    return { employee_backend: runs.backend_key, employee_launch_model: model,
      employee_launch_reasoning_effort: runs.model ? runs.reasoning_effort : start.data?.reasoning_effort ?? null, employee_account_id: account };
  }
  $effect(() => { if (restart.error) open = true; });
</script>

{#if words}
  <ProblemLine line={words.line} bind:open data-worker-error>
    {#each words.body as sentence, index}
      <p>{sentence}{#if words.action && index === 0}{" "}<ConnectGitHubLink />, then press Restart and retry.{/if}</p>
    {/each}
    {#if words.ends}<pre class="worker-error-ends">{words.ends}</pre>{/if}
    {#if words.link}<p><a href={words.link.href} target="_blank" rel="noopener" data-worker-error-link>{words.link.label}</a></p>{/if}
    {#if words.warn}<p>{words.warn}</p>{/if}
    {#if restart.error}<p class="failure" role="alert">{errorMessage(restart.error)}</p>{/if}
    {#snippet actions()}
      <Button variant="ghost" disabled={restart.busy} onclick={() => (open = false)}>Cancel</Button>
      {#if options.length}<ChoiceMenu label="Account" placeholder="Choose an account" {options} value={account} disabled={restart.busy} onchange={value => (picked = value)} />{/if}
      <Button variant="secondary" disabled={restart.busy || (options.length > 0 && account === "")} onclick={() => void restart.restart(restartRequest(words.retry.request))} data-worker-restart>{restart.busy ? words.retry.busyLabel : words.retry.label}</Button>
    {/snippet}
  </ProblemLine>
{/if}

<style>
  .worker-error-ends { margin:0 0 var(--space-2); white-space:pre-wrap; overflow-wrap:anywhere; font-family:var(--font-mono); font-size:var(--type-xs); color:var(--tone-primary); }
</style>
