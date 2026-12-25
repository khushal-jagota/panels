<script lang="ts">
  import { createQuery, createQueries, useQueryClient } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { githubQuery, machineConnection, signOutOfGitHub } from "../../lib/github/github";
  import type { Machine } from "../../lib/machines/contracts";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import GitHubSignInSheet from "../github/GitHubSignInSheet.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";

  const client = useQueryClient();
  const machines = createQuery(() => queries.machines());
  const known = $derived(machines.data?.machines ?? []);
  const available = $derived(known.filter(machine => machine.available));
  const reads = createQueries(() => ({ queries: available.map(machine => githubQuery(machine.machine_id)) }));
  const readOf = $derived(new Map(available.map((machine, index) => [machine.machine_id, reads[index]])));
  const connected = $derived(available.filter(machine => readOf.get(machine.machine_id)?.data?.state === "connected"));

  let signIn: GitHubSignInSheet;
  const reread = (machineId: string) => client.invalidateQueries({ queryKey: githubQuery(machineId).queryKey });

  let signOutSheet: SettingsSheet;
  let leaving = $state<Machine | null>(null);
  let signingOut = $state(false);
  let signOutError = $state<string | null>(null);
  function askSignOut(machine: Machine): void {
    leaving = machine;
    signOutError = null;
    signOutSheet.open();
  }
  async function signOut(): Promise<void> {
    if (leaving === null) return;
    signingOut = true;
    signOutError = null;
    try {
      await signOutOfGitHub(leaving.machine_id);
      await reread(leaving.machine_id);
      await signOutSheet.close();
    } catch (error) {
      signOutError = errorMessage(error);
      // A request that failed here can still have finished on the machine.
      void reread(leaving.machine_id);
    } finally {
      signingOut = false;
    }
  }
</script>

<SettingsPage title="GitHub">
  {#snippet meta()}The Boss, Managers and staff can read and change your code on GitHub.{/snippet}
  <SettingsRead error={machines.error} hasData={machines.data !== undefined} onRetry={() => machines.refetch()} loadingText="Loading machines…">
    <SettingsSection title="Machines" first>
      {#each known as machine (machine.machine_id)}
        {@const read = readOf.get(machine.machine_id)}
        {@const connection = machineConnection({ available: machine.available, status: read?.data ?? null, reading: read?.isFetching ?? false,
          error: read?.error ? errorMessage(read.error) : null, othersConnected: connected.length > 0 })}
        <SettingsRow label={machine.name} description={connection.text} rowId={`github:${machine.machine_id}`}>
          {#snippet control()}
            {#if connection.action === "sign_out"}
              <Button variant="ghost" onclick={() => askSignOut(machine)}>Sign out</Button>
            {:else if connection.action === "connect"}
              <Button onclick={() => signIn.connect({ machineId: machine.machine_id, name: machine.name, available: true, ghInstalled: read?.data?.gh_installed ?? true })}>Connect</Button>
            {:else if connection.action === "check_again"}
              <Button onclick={() => void read?.refetch()}>Check again</Button>
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  </SettingsRead>
</SettingsPage>

<GitHubSignInSheet bind:this={signIn} onChanged={reread} />

<SettingsSheet bind:this={signOutSheet} title="Sign out of GitHub" onCancel={() => { if (!signingOut) void signOutSheet.close(); }}>
  <p>This also signs you out in the terminal on {leaving?.name}.</p>
  {#if signOutError}<p role="alert">{signOutError}</p>{/if}
  <div class="settings-actions">
    <Button variant="ghost" disabled={signingOut} onclick={() => void signOutSheet.close()}>Cancel</Button>
    <Button variant="primary" disabled={signingOut} onclick={() => void signOut()}>{signingOut ? "Signing out…" : "Sign out"}</Button>
  </div>
</SettingsSheet>
