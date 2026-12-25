<script lang="ts">
  /* A Worker or a command whose step errored: one red line, in the ErrorLine look. Pressed, it opens in
     place into the same red surface: what happened, and Cancel and the button that
     tries again. */
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "./Button.svelte";
  import ChoiceMenu from "./ChoiceMenu.svelte";
  import { accountCards, accountDetail, chosenAccountId } from "../lib/conversation/accountCards";
  import { removedAccount } from "../lib/agentAccounts";
  import { jsonQuery } from "../lib/queryCatalogue";
  import type { ConversationView } from "../lib/conversation/wire";
  import DetailsChevron from "./conversation/DetailsChevron.svelte";
  import { settingsHref } from "../lib/settings/address";
  import { useForGit } from "../lib/github/github";
  import { queries } from "../lib/queryCatalogue";
  import { machineName } from "../lib/ticketMachines";
  import { isCommandStage } from "../lib/lifecycle";
  import { errorMessage } from "../lib/ui";
  import { commandErrorWords, workerErrorWords, type RestartRequest } from "../lib/workerError";
  import type { WorkerRestart } from "../lib/workerRestart.svelte";
  import type { ValidWorkspaceTicket } from "../lib/ticketWorkspace/contracts";

  let { ticket, restart }: { ticket: ValidWorkspaceTicket; restart: WorkerRestart } = $props();
  const machines = createQuery(() => queries.machines());
  const words = $derived(ticket.worker_error_reason
    ? isCommandStage(ticket) ? commandErrorWords(ticket.worker_error_reason) : workerErrorWords(ticket.worker_error_reason, ticket.unresolved_decision_feedback ?? [], machineName(ticket.locale, ticket.machine_id, machines.data?.machines), ticket.worker_error_detail)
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
  const options = $derived.by(() => {
    if (!choosesAccount || !runs) return [];
    const own = accountCards(cards.data ?? []).filter(card => card.backend_key === runs.backend_key);
    if (own.length < 2 && !presentRemoved) return [];
    return own.map(card => ({
      value: card.account_id,
      label: card.account_name ?? accounts.data?.accounts.find(account => account.account_id === card.account_id)?.name ?? "",
      detail: accountDetail(card), disabled: !card.readiness.selectable
    }));
  });
  let picked = $state<string | null>(null);
  const account = $derived(picked ?? (presentRemoved ? "" : present ?? ""));
  $effect(() => { void [ticket.id, present]; picked = null; });
  function restartRequest(request: RestartRequest): RestartRequest {
    const model = runs?.model ?? start.data?.model;
    if (!options.length || !runs || !model || account === "" || account === present) return request;
    return { employee_backend: runs.backend_key, employee_launch_model: model,
      employee_launch_reasoning_effort: runs.model ? runs.reasoning_effort : start.data?.reasoning_effort ?? null, employee_account_id: account };
  }
  let curing = $state(false);
  let cured = $state(false);
  let cureError = $state<unknown>(null);
  const errorKey = $derived(JSON.stringify([ticket.id, ticket.worker_error_reason]));
  $effect(() => { void errorKey; cured = false; cureError = null; });
  async function useConnectedAccount(): Promise<void> {
    curing = true;
    cureError = null;
    try {
      await useForGit(ticket.machine_id);
      cured = true;
    } catch (error) {
      cureError = error;
    } finally {
      curing = false;
    }
  }
  const uid = $props.id();
  $effect(() => { if (restart.error) open = true; });
</script>

{#if words}
  <section class="worker-error" class:is-open={open} data-worker-error>
    <button type="button" class="error-line worker-error-line" aria-expanded={open} aria-controls={`worker-error-${uid}`} onclick={() => (open = !open)}>
      <span class="error-message">{words.line}</span>
      <span class="worker-error-chevron"><DetailsChevron {open} /></span>
    </button>
    {#if open}
      <div class="worker-error-card" id={`worker-error-${uid}`}>
        {#each words.body as sentence, index}
          <p>{sentence}{#if words.action && index === 0}{" "}{#if words.action.kind === "connect_github"}<a href={settingsHref("github")}>{words.action.words}</a>{:else}<button type="button" class="text-link" disabled={curing} onclick={() => void useConnectedAccount()} data-worker-error-cure>{words.action.words}</button>{/if}, then press Restart and retry.{/if}</p>
        {/each}
        {#if cured}<p role="status">Git uses the new account now.</p>{/if}
        {#if cureError}<p class="worker-error-failure" role="alert">{errorMessage(cureError)}</p>{/if}
        {#if words.ends}<pre class="worker-error-ends">{words.ends}</pre>{/if}
        {#if words.link}<p><a href={words.link.href} target="_blank" rel="noopener" data-worker-error-link>{words.link.label}</a></p>{/if}
        {#if words.warn}<p>{words.warn}</p>{/if}
        {#if restart.error}<p class="worker-error-failure" role="alert">{errorMessage(restart.error)}</p>{/if}
        <div class="worker-error-actions">
          <Button variant="ghost" disabled={restart.busy} onclick={() => (open = false)}>Cancel</Button>
          {#if options.length}<ChoiceMenu label="Account" placeholder="Choose an account" {options} value={account} disabled={restart.busy} onchange={value => (picked = value)} />{/if}
          <Button variant="secondary" disabled={restart.busy || (options.length > 0 && account === "")} onclick={() => void restart.restart(restartRequest(words.retry.request))} data-worker-restart>{restart.busy ? words.retry.busyLabel : words.retry.label}</Button>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .worker-error { margin-top: var(--space-3); }
  .worker-error-line { width: 100%; border: 0; color: inherit; font: inherit; font-size: var(--type-body); text-align: left; cursor: pointer; transition: filter var(--motion-fast) var(--motion-ease); }
  .worker-error-line:hover { filter: brightness(1.15); }
  .worker-error-line:focus-visible { outline: 2px solid var(--accent-bright); outline-offset: 2px; }
  .worker-error-chevron { margin-left: auto; align-self: center; display: inline-flex; color: var(--tone-secondary); }
  .is-open .worker-error-line { border-radius: var(--radius-md) var(--radius-md) 0 0; }
  .worker-error-card { background: var(--error-surface); border-radius: 0 0 var(--radius-md) var(--radius-md); padding: 0 var(--space-3) var(--space-3) calc(var(--space-3) + 6px + var(--space-2)); color: var(--tone-secondary); }
  .worker-error-card p { margin: 0 0 var(--space-1); }
  .worker-error-ends { margin:0 0 var(--space-2); white-space:pre-wrap; overflow-wrap:anywhere; font-family:var(--font-mono); font-size:var(--type-xs); color:var(--tone-primary); }
  .worker-error-card button.text-link { padding:0; border:0; background:none; font:inherit; cursor:pointer; }
  button.text-link:disabled { color:inherit; cursor:default; }
  .worker-error-failure { color: var(--accent-error); }
  .worker-error-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
</style>
