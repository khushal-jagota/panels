<script lang="ts">
  /** The page of The Boss opens a step of the setup again: his agent, or the code. */
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import { onDestroy } from "svelte";
  import { bossLooksDifferent } from "../../lib/avatars/avatars.svelte";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { officeLater } from "../../lib/homeSetup/officeLater.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import Office from "../office/Office.svelte";
  import ChooseAgents from "./ChooseAgents.svelte";
  import ChooseModel from "./ChooseModel.svelte";
  import ConnectGitHub from "./ConnectGitHub.svelte";

  const client = useQueryClient();
  const avatars = createQuery(() => queries.avatars());
  // The step stays while the office leaves.
  const step = officeLater.step;
  let model = $state(false);
  let agentPick = $state<string | null>(null);
  let modelPick = $state<string | null>(null);
  homeAgents.inSetup = true;
  onDestroy(() => { homeAgents.inSetup = false; });

  async function done(): Promise<void> {
    officeLater.step = null;
    await client.invalidateQueries({ queryKey: queries.firstTask().queryKey });
  }
  async function agentChosen(backendKey: string, chosen: string, accountId: string): Promise<void> {
    await mutateJson("/api/home-setup/agent", { method: "PUT", body: { backend_key: backendKey, account_id: accountId, model: chosen, after_setup: true } });
    await done();
  }
</script>

{#snippet boss(size: number)}<FeltAvatar owner={{ kind: "chief" }} {size} role="hero" />{/snippet}
<Office fadesIn page={() => document.querySelector(".board-workspace-right")} chair={boss} picked={bossLooksDifferent(avatars.data)}>
  {#if step === "code"}
    <ConnectGitHub skip="Not now" ondone={done} />
  {:else if !model}
    <ChooseAgents machineId={null} home={null} onback={() => void done()} onchosen={async () => { model = true; }} />
  {:else}
    <ChooseModel bind:agentPick bind:modelPick onback={() => { model = false; }} onchosen={agentChosen} />
  {/if}
</Office>
