<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { untrack } from "svelte";
  import type { CloudView, KeptCloudWork } from "../../../../server/shared/cloud";
  import { askToPush, changedWork, deleteWithWork, startNew, tryAgain } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { cloudProblemWords, type CloudAct, type CloudLink, type CloudOwnerKind, type CloudStep } from "../../lib/cloud/words";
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
  const signIn = $derived(problem?.kind === "sign_in" ? signIns.data?.sign_ins.find(item => (item.account_id ?? item.backend_key) === problem.account) : undefined);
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
  /** Until the home names the page of the seller, the account in Connections leads there. */
  const billing = $derived(accounts.data?.cloud_accounts[0]?.billing_address ?? settingsHref("connections"));
  const hrefs = $derived<Record<CloudLink, string>>({ see_computers: settingsHref("machines", "cloud"), open_billing: billing, change_plan: billing });
  const isLink = (step: CloudStep): step is CloudLink => step in hrefs;
  function act(step: CloudAct): unknown {
    switch (step) {
      case "sign_in": return problem?.kind === "sign_in" ? setUpCloud({ agent: problem.account || agent, again: problem.account }) : undefined;
      case "try_again": return tryAgain(machineId);
      case "start_new": return startNew(machineId);
      case "ask_to_push": return askToPush(owner, conversationId);
      case "delete_with_work": return deleteWithWork(machineId, work ?? { kept: [], count: 0 });
      // The type check refuses a step without a case.
      default: return step satisfies never;
    }
  }
  async function take(step: CloudAct): Promise<void> {
    if (busy || problem === null) return;
    if (step === "delete_with_work" && !sure) { sure = true; return; }
    busy = true;
    error = null;
    const pressed = what;
    try {
      await act(step);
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
        {@const armed = step === "delete_with_work" && sure}
        {#if isLink(step)}
          {@const outside = !hrefs[step].startsWith("#")}
          <Button {variant} href={hrefs[step]} target={outside ? "_blank" : undefined} rel={outside ? "noopener noreferrer" : undefined}>{label}</Button>
        {:else}<Button {variant} class={armed ? "cloud-delete" : ""} disabled={busy} onclick={() => void take(step)}>{armed ? "Delete the work" : label}</Button>{/if}
      {/each}
    {/snippet}
  </ProblemLine>
{/if}

<style>
  .work { margin-top:var(--space-3); }
  :global(.cloud-delete.button) { color:var(--accent-error); }
</style>
