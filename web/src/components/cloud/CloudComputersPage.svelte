<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { readSetupFacts } from "../../lib/cloud/setupFacts.svelte";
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
  const inReview = $derived(new Set((review.data?.entries ?? []).flatMap(entry => entry.kind === "ticket" ? [entry.id] : [])));
  const accounts = $derived(!setup.facts ? [] : [
    ...setup.facts.cloudAccounts.map(account => ({ key: account.account_id, name: CLOUD_SELLER.name, account: account.name })),
    ...ownSignIns(setup.facts.signIns).map(item => ({ key: item.backend_key, name: cloudAccount(item.backend_key, setup.facts!.drivers, item).name, account: signInLabel(item, setup.facts!.drivers) })),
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
    {#if accounts.length}
      <SettingsSection>
        {#each accounts as { key, name, account } (key)}
          <SettingsRow label={name} value={{ text: account ?? "" }} href={settingsHref("connections")} rowId={`cloud:account:${key}`} />
        {/each}
      </SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>
