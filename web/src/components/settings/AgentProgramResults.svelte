<script lang="ts">
  import type { UpdateStatus } from "../../lib/updates/contracts";
  import { settingsHref } from "../../lib/settings/address";
  import { mutateJson } from "../../lib/mutate";
  import Button from "../Button.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  let { status }: { status: UpdateStatus } = $props();
  let trying = $state<Record<string, boolean>>({});
  let failed = $state<string | null>(null);
  async function retry(id: string) {
    if (!status.attempt || trying[id]) return;
    trying[id] = true;
    failed = null;
    try {
      await mutateJson(`/api/updates/attempts/${encodeURIComponent(status.attempt.attempt_id)}/programs/${encodeURIComponent(id)}/retry`, { method: "POST" });
    } catch { failed = id; }
    finally { trying[id] = false; }
  }
</script>

<SettingsPage title="Agent programs" parent={{ label: "Devices", href: settingsHref("devices") }}>
  {#each status.agent_programs ?? [] as machine, index (machine.machine_id)}
    <SettingsSection title={machine.name} first={index === 0} rows={!!machine.programs.length} note={machine.note}>
      {#each machine.programs as program}
        {@const id = program.retry_id}
        <SettingsRow label={program.name} value={{ text: program.result, failed: !!id }}
          description={program.step} error={id && failed === id ? "Could not start the update. Try again." : null}>
          {#snippet control()}
            {#if id}
              <Button disabled={trying[id]} aria-label={`Try ${program.name} again on ${machine.name}`} onclick={() => retry(id)}>Try again</Button>
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  {:else}
    <p class="settings-none">No recent program updates.</p>
  {/each}
</SettingsPage>
