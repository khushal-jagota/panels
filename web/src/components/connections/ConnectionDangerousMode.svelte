<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { saveConnectionDangerousMode } from "../../lib/connections/connect";
  import { queries } from "../../lib/queryCatalogue";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";

  /* One switch in two places: on the Connections page, and under the agent programs. */
  let { rowId, title, note }: { rowId: string; title?: string; note?: string } = $props();
  const mode = createQuery(() => queries.connectionDangerousMode());
</script>

<div class="connection-switch">
  <SettingsRead {title} first={false} error={mode.error} hasData={mode.data !== undefined} onRetry={() => mode.refetch()}
    loadingText="Loading Dangerous mode for connections…" failure="Could not read Dangerous mode for connections." rows={1} switches>
    <SettingsSection {title} {note}>
      <SettingsSwitchRow label="Dangerous mode for connections" danger {rowId}
        description="Connected services stop asking. Your agents can send, change and delete without you. A tool that is Off stays blocked."
        checked={mode.data?.enabled ?? false} save={saveConnectionDangerousMode}
        failureText="Could not save. Regular Staff did not change Dangerous mode for connections." />
    </SettingsSection>
  </SettingsRead>
</div>
