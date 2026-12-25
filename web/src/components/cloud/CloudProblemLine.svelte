<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import type { CloudView, KeptCloudWork } from "../../../../server/shared/cloud";
  import { askToPush, changedWork, deleteWithWork, startNew, tryAgain } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { cloudProblemWords, type CloudOwnerKind, type CloudStep } from "../../lib/cloud/words";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ProblemLine from "../ProblemLine.svelte";
  import KeptWorkList from "../settings/KeptWorkList.svelte";

  /* The one problem of a cloud computer, at the top of the page of its task or its Manager. */
  let { cloud, owner, machineId, conversationId, agent, isDone = false }: {
    cloud: CloudView | null | undefined;
    owner: { kind: CloudOwnerKind; id: string };
    machineId: string;
    conversationId: string | null;
    agent: string;
    isDone?: boolean;
  } = $props();
  const problem = $derived(cloud?.problem ?? null);
  const drivers = createQuery(() => queries.drivers());
  const signIns = createQuery(() => ({ ...queries.agentSignIns(), enabled: problem?.kind === "sign_in" }));
  const signIn = $derived(problem?.kind === "sign_in" ? signIns.data?.sign_ins.find(({ backend_key }) => backend_key === problem.account) : undefined);
  const words = $derived(problem && cloudProblemWords(problem, owner.kind, drivers.data?.drivers, signIn, isDone));
  /** What the home found at a press, when it is not what the person saw. */
  let found = $state<KeptCloudWork | null>(null);
  const work = $derived(found ?? words?.work ?? null);
  /** A new problem or other work opens the line again and takes back a first press. */
  const what = $derived(JSON.stringify([owner, problem]));
  let open = $state(true);
  let sure = $state(false);
  let busy = $state(false);
  let error = $state<unknown>(null);
  $effect(() => { void what; untrack(() => { open = true; sure = false; busy = false; error = null; found = null; }); });

  const needsBilling = $derived(problem?.kind === "payment" || problem?.kind === "plan_full");
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: needsBilling }));
  const billing = $derived(accounts.data?.cloud_accounts[0]?.billing_address);
  const hrefs = $derived<Partial<Record<CloudStep, string>>>({ see_computers: settingsHref("machines", "cloud"), open_billing: billing, change_plan: billing });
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
      else await deleteWithWork(machineId, work ?? { kept: [], count: 0 });
    } catch (cause) {
      if (pressed !== what) return;
      const changed = changedWork(cause);
      // The first check of a computer that does not start only shows its work.
      if (!changed || work) error = cause;
      if (changed) { found = changed; sure = false; }
    } finally { if (pressed === what) busy = false; }
  }
</script>

{#if words}
  <ProblemLine line={words.line} tone={words.tone} bind:open data-cloud-problem={problem?.kind}>
    <p>{words.body}</p>
    {#if work}<div class="work"><KeptWorkList kept={work.kept} count={work.count} /></div>{/if}
    {#if error}<p class="failure" role="alert">{errorMessage(error)}</p>{/if}
    {#snippet actions()}
      {#each words.steps as { step, label, variant } (step)}
        {#if step === "delete_with_work" && sure}<Button {variant} class="cloud-delete" disabled={busy} onclick={() => void take(step)}>Delete the work</Button>
        {:else if hrefs[step]?.startsWith("#")}<Button {variant} href={hrefs[step]}>{label}</Button>
        {:else if hrefs[step]}<Button {variant} href={hrefs[step]} target="_blank" rel="noopener noreferrer">{label}</Button>
        {:else}<Button {variant} disabled={busy} onclick={() => void take(step)}>{label}</Button>{/if}
      {/each}
    {/snippet}
  </ProblemLine>
{/if}

<style>
  .work { margin-top:var(--space-3); }
  :global(.cloud-delete.button) { color:var(--accent-error); }
</style>
