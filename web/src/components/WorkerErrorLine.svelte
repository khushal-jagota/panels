<script lang="ts">
  /* A Worker or a command whose step errored: one red line, in the ErrorLine look. Pressed, it opens in
     place into the same red surface: what happened, and Cancel and the button that
     tries again. */
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "./Button.svelte";
  import DetailsChevron from "./conversation/DetailsChevron.svelte";
  import { settingsHref } from "../lib/settings/address";
  import { useForGit } from "../lib/github/github";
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
  // A restart that failed opens the card, so its reason is in view.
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
          <p>{sentence}{#if words.action && index === 0}{" "}{#if words.action.kind === "connect_github"}<a class="worker-error-cure" href={settingsHref("github")}>{words.action.words}</a>{:else}<button type="button" class="worker-error-cure" disabled={curing} onclick={() => void useConnectedAccount()} data-worker-error-cure>{words.action.words}</button>{/if}, then press Restart and retry.{/if}</p>
        {/each}
        {#if cured}<p role="status">Git uses the new account now.</p>{/if}
        {#if cureError}<p class="worker-error-failure" role="alert">{errorMessage(cureError)}</p>{/if}
        {#if words.ends}<pre class="worker-error-ends">{words.ends}</pre>{/if}
        {#if words.link}<p><a href={words.link.href} target="_blank" rel="noopener" data-worker-error-link>{words.link.label}</a></p>{/if}
        {#if words.warn}<p>{words.warn}</p>{/if}
        {#if restart.error}<p class="worker-error-failure" role="alert">{errorMessage(restart.error)}</p>{/if}
        <div class="worker-error-actions">
          <Button variant="ghost" disabled={restart.busy} onclick={() => (open = false)}>Cancel</Button>
          <Button variant="secondary" disabled={restart.busy} onclick={() => void restart.restart(words.retry.request)} data-worker-restart>{restart.busy ? words.retry.busyLabel : words.retry.label}</Button>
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
  .worker-error-card a { color:var(--link-ink); }
  .worker-error-card .worker-error-cure { padding:0; border:0; background:none; color:var(--tone-strong); font:inherit; text-decoration:underline; text-underline-offset:3px; cursor:pointer; }
  .worker-error-cure:disabled { color:inherit; cursor:default; }
  .worker-error-failure { color: var(--accent-error); }
  .worker-error-actions { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
</style>
