<script lang="ts">
  /* A Worker or a command whose step errored: one red line, in the ErrorLine look. Pressed, it opens in
     place into the same red surface: what happened, and Cancel and the button that
     tries again. */
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "./Button.svelte";
  import ProblemLine from "./ProblemLine.svelte";
  import ConnectGitHubLink from "./connections/ConnectGitHubLink.svelte";
  import { queries } from "../lib/queryCatalogue";
  import { machineName } from "../lib/ticketMachines";
  import { isCommandStage } from "../lib/lifecycle";
  import { errorMessage } from "../lib/ui";
  import { commandErrorWords, workerErrorWords } from "../lib/workerError";
  import type { WorkerRestart } from "../lib/workerRestart.svelte";
  import type { ValidWorkspaceTicket } from "../lib/ticketWorkspace/contracts";

  let { ticket, restart }: { ticket: ValidWorkspaceTicket; restart: WorkerRestart } = $props();
  const machines = createQuery(() => queries.machines());
  const words = $derived(ticket.worker_error_reason
    ? isCommandStage(ticket) ? commandErrorWords(ticket.worker_error_reason) : workerErrorWords(ticket.worker_error_reason, ticket.unresolved_decision_feedback ?? [], machineName(ticket.locale, ticket.machine_id, machines.data?.machines), ticket.worker_error_detail)
    : null);
  let open = $state(false);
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
      <Button variant="secondary" disabled={restart.busy} onclick={() => void restart.restart(words.retry.request)} data-worker-restart>{restart.busy ? words.retry.busyLabel : words.retry.label}</Button>
    {/snippet}
  </ProblemLine>
{/if}

<style>
  .worker-error-ends { margin:0 0 var(--space-2); white-space:pre-wrap; overflow-wrap:anywhere; font-family:var(--font-mono); font-size:var(--type-xs); color:var(--tone-primary); }
</style>
