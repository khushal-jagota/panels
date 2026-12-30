<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { saveConnectionDangerousMode } from "../../lib/connections/connect";
  import { queries } from "../../lib/queryCatalogue";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";

  /* One switch in two places: on the Connections page, and under Dangerous mode in a card of its caller. */
  let { rowId, bare = false }: { rowId: string; /** The caller has the card. */ bare?: boolean } = $props();
  const mode = createQuery(() => queries.connectionDangerousMode());
</script>

{#snippet row()}
  <SettingsSwitchRow label="Dangerous mode for connections" danger {rowId}
    description="Agents can send, change and delete without asking. Personal WhatsApp replies still need your approval. Tools set to Off stay blocked."
    checked={mode.data?.enabled ?? false} save={saveConnectionDangerousMode}
    failureText="Could not save. Regular Staff did not change Dangerous mode for connections." />
{/snippet}

{#if bare}{#if mode.data}{@render row()}{/if}
{:else}
  <div class="connection-switch">
    <SettingsRead first={false} error={mode.error} hasData={mode.data !== undefined} onRetry={() => mode.refetch()}
      loadingText="Loading Dangerous mode for connections…" failure="Could not read Dangerous mode for connections." rows={1} switches>
      <SettingsSection>{@render row()}</SettingsSection>
    </SettingsRead>
  </div>
{/if}
