<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import type { CloudView } from "../../../../server/shared/cloud";
  import { askToPush, deleteWithWork, isChangedWork, startNew, tryAgain } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { cloudProblemWords, CLOUD_SELLER, type CloudOwnerKind, type CloudStep } from "../../lib/cloud/words";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ProblemLine from "../ProblemLine.svelte";
  import KeptWorkList from "../settings/KeptWorkList.svelte";

  /* The one problem of a cloud computer, at the top of the page of its task or its Manager. */
  let { cloud, owner, machineId, conversationId, agent }: {
    cloud: CloudView | null | undefined;
    owner: { kind: CloudOwnerKind; id: string };
    machineId: string;
    conversationId: string | null;
    agent: string;
  } = $props();
  const problem = $derived(cloud?.problem ?? null);
  const drivers = createQuery(() => queries.drivers());
  const words = $derived(problem && cloudProblemWords(problem, owner.kind, drivers.data?.drivers));
  /** A new problem or other work opens the line again and takes back a first press. */
  const what = $derived(JSON.stringify([owner, problem]));
  let open = $state(true);
  let sure = $state(false);
  let busy = $state(false);
  let error = $state<unknown>(null);
  $effect(() => { void what; untrack(() => { open = true; sure = false; busy = false; error = null; }); });

  const HREF: Partial<Record<CloudStep, string>> = {
    see_computers: settingsHref("machines", "cloud"), open_billing: CLOUD_SELLER.billing_page, change_plan: CLOUD_SELLER.billing_page,
  };
  async function take(step: CloudStep): Promise<void> {
    if (busy || problem === null) return;
    if (step === "sign_in" && problem.kind === "sign_in") return setUpCloud({ agent, again: problem.account });
    if (step === "delete_with_work" && !sure) { sure = true; return; }
    busy = true;
    error = null;
    const pressed = what;
    try {
      if (step === "try_again") await tryAgain(machineId);
      else if (step === "start_new") await startNew(machineId);
      else if (step === "ask_to_push") await askToPush(owner, conversationId);
      else if (problem.kind === "work_not_pushed") await deleteWithWork(machineId, problem);
    } catch (cause) {
      if (pressed !== what) return;
      error = cause;
      if (isChangedWork(cause)) sure = false;
    } finally { if (pressed === what) busy = false; }
  }
</script>

{#if words}
  <ProblemLine line={words.line} tone={words.tone} bind:open data-cloud-problem={problem?.kind}>
    <p>{words.body}</p>
    {#if words.work}<div class="work"><KeptWorkList kept={words.work.kept} count={words.work.count} /></div>{/if}
    {#if error}<p class="failure" role="alert">{errorMessage(error)}</p>{/if}
    {#snippet actions()}
      {#each words.steps as { step, label, variant } (step)}
        {#if step === "delete_with_work" && sure}<Button {variant} class="cloud-delete" disabled={busy} onclick={() => void take(step)}>Delete the work</Button>
        {:else if HREF[step]?.startsWith("#")}<Button {variant} href={HREF[step]}>{label}</Button>
        {:else if HREF[step]}<Button {variant} href={HREF[step]} target="_blank" rel="noopener noreferrer">{label}</Button>
        {:else}<Button {variant} disabled={busy} onclick={() => void take(step)}>{label}</Button>{/if}
      {/each}
    {/snippet}
  </ProblemLine>
{/if}

<style>
  .work { margin-top:var(--space-3); }
  :global(.cloud-delete.button) { color:var(--accent-error); }
</style>
