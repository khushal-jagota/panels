<script lang="ts">
  import type { Snippet } from "svelte";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import ErrorLine from "../ErrorLine.svelte";
  import { archiveFailures } from "../../lib/managers/archive.svelte";
  import ManagerHeader from "../ManagerHeader.svelte";
  import HolderActions from "./HolderActions.svelte";
  import PageLine from "./PageLine.svelte";
  import PageRecap from "./PageRecap.svelte";
  import AvatarTrigger from "../avatars/AvatarTrigger.svelte";
  import type { RecapTimes } from "../../lib/pageHeader/contracts";

  let { owner, name, machineId, place, stateFact = null, settled = false, archived = false, recap, recapArrives = false, title }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    name: string;
    machineId?: string;
    place?: string;
    stateFact?: string | null;
    settled?: boolean;
    archived?: boolean;
    recap?: { text: string } & RecapTimes;
    recapArrives?: boolean;
    title: Snippet;
  } = $props();

  let error = $state<unknown>(null);
  const shownError = $derived(error ?? (owner.kind === "manager" ? archiveFailures.get(owner.id) : null));
</script>

<ManagerHeader {title}>
  {#snippet avatar()}<AvatarTrigger {owner} {name} />{/snippet}
  {#snippet line()}
    <PageLine facts={[place ?? name]} factOwner={owner.kind === "chief" ? owner : null} {stateFact} nameOwner={owner}>
      {#snippet controls()}
        <HolderActions {owner} {machineId} {settled} {archived} bind:error />
      {/snippet}
    </PageLine>
  {/snippet}
  {#if recap}
    <div class:page-arrives={recapArrives}>
    <PageRecap kind={owner.kind} id={owner.kind === "chief" ? "chief" : owner.id} recap={recap.text} times={recap} canAsk={!archived}>
      {#snippet outcomes()}{#if shownError}<ErrorLine error={shownError} />{/if}{/snippet}
    </PageRecap>
    </div>
  {:else if shownError}<ErrorLine error={shownError} />{/if}
</ManagerHeader>
