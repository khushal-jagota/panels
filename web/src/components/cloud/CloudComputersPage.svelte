<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { readSetupFacts } from "../../lib/cloud/setupFacts.svelte";
  import Button from "../Button.svelte";
  import { setUpCloud } from "../../lib/cloud/setup";
  import LeftComputerRow from "./LeftComputerRow.svelte";
  import { cloudAccount, cloudComputerState, CLOUD_SELLER, ownSignIns, signInLabel } from "../../lib/cloud/words";
  import { CLOUD } from "../../lib/machines/knownMachines.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import SettingsPage from "../settings/SettingsPage.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";

  /* Every cloud computer with what it does now, and the accounts that they use. */
  const computers = createQuery(() => queries.cloudComputers());
  const review = createQuery(() => ({ ...queries.reviewQueue(), notifyOnChangeProps: "all" as const }));
  const setup = readSetupFacts();
  /** Their task or Manager is deleted, and only this page can still show them. */
  const left = $derived((computers.data?.computers ?? []).flatMap(({ machine_id, owner, problem }) => owner === null && (problem?.kind === "work_not_pushed" || problem?.kind === "setup_failed") ? [{ machine_id, problem }] : []));
  const inReview = $derived(new Set((review.data?.entries ?? []).flatMap(entry => entry.kind === "ticket" ? [entry.id] : [])));
  const unsigned = $derived(setup.facts?.signIns.filter(item => item.account_name && item.state === "none") ?? []);
  const accounts = $derived(!setup.facts ? [] : [
    ...setup.facts.cloudAccounts.map(account => ({ key: account.account_id, name: CLOUD_SELLER.name, account: account.name })),
    ...ownSignIns(setup.facts.signIns).map(item => ({ key: item.account_id ?? item.backend_key, name: cloudAccount(item.backend_key, setup.facts!.drivers, item).name, account: signInLabel(item, setup.facts!.drivers) })),
  ]);
</script>

<SettingsPage title={CLOUD.name} parent={{ label: "Machines", href: settingsHref("machines") }}>
  <SettingsRead error={computers.error} hasData={computers.data !== undefined} onRetry={() => computers.refetch()} loadingText="Loading…">
    <SettingsSection first>
      {#each computers.data?.computers.filter(computer => computer.owner !== null) ?? [] as computer (computer.machine_id)}
        {@const owner = computer.owner!}
        <SettingsRow label={owner.title} description={cloudComputerState(computer, owner.kind === "ticket" && inReview.has(owner.id))}
          href={workspaceAddress({ kind: owner.kind, id: owner.id })} rowId={`cloud:${computer.machine_id}`} />
      {:else}
        <SettingsRow label="No computer now" description="Each task gets its own. It goes away when the task is done." rowId="cloud:none" />
      {/each}
    </SettingsSection>
    {#if left.length}
      <SettingsSection>
        {#each left as { machine_id, problem } (machine_id)}<LeftComputerRow machineId={machine_id} {problem} />{/each}
      </SettingsSection>
    {/if}
    {#if accounts.length}
      <SettingsSection>
        {#each accounts as { key, name, account } (key)}
          <SettingsRow label={name} value={{ text: account ?? "" }} href={settingsHref("connections")} rowId={`cloud:account:${key}`} />
        {/each}
      </SettingsSection>
    {/if}
    {#if unsigned.length}
      <SettingsSection>
        {#each unsigned as item (item.account_id)}
          <SettingsRow label={cloudAccount(item.backend_key, setup.facts?.drivers, item).name} rowId={`cloud:setup:${item.account_id}`}>
            {#snippet actions()}<Button onclick={() => setUpCloud({ agent: item.account_id ?? item.backend_key })}>Set up</Button>{/snippet}
          </SettingsRow>
        {/each}
      </SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>
