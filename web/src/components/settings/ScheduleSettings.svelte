<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { automationGroups } from "../../lib/settings/automation";
  import { cadence, outcome, when } from "../../../../server/schedules/logic/display";
  import { describe_reads } from "../../../../server/watches/logic/display";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import ScriptRow from "./ScriptRow.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";

  const schedules = createQuery(() => queries.schedules());
  const watches = createQuery(() => queries.watches());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const groups = $derived(automationGroups(schedules.data ?? [], watches.data?.groups ?? []));
</script>

<SettingsPage title="Schedules">
  <SettingsRead error={schedules.error ?? watches.error} hasData={schedules.data !== undefined && watches.data !== undefined}
    onRetry={() => Promise.all([schedules.refetch(), watches.refetch()])} loadingText="Loading schedules…">
    {#each groups as group, index (group.manager_id)}
      <SettingsSection title={group.manager} first={index === 0}>
        {#snippet lead()}
          <FeltAvatar owner={group.manager_id === "chief" ? { kind: "chief" } : { kind: "manager", id: group.manager_id }} size={28} role="still" />
        {/snippet}
        {#each group.scripts as script (script.id)}
          <ScriptRow {script} {zone} />
        {/each}
        {#each group.schedules as row (row.name)}
          {@const zone = row.timing.zone}
          {@const place = zone.split("/").at(-1)?.replaceAll("_", " ")}
          {@const last = row.last_at === null ? null : when(row.last_at, zone, "date") + ", " + outcome(row)}
          <SettingsRow
            label={row.name}
            description={`${row.kind === "wake" ? "Manager wake" : "Task"}, ${cadence(row.timing)}, ${place}`}
            value={{
              text: row.next_at === null ? "No further runs" : "Next: " + when(row.next_at, zone),
              detail: last,
              failed: row.result === "failed",
            }}
          />
        {/each}
      </SettingsSection>
    {:else}
      <SettingsSection first><p class="settings-none">No tasks, Manager wakes or scripts are set up.</p></SettingsSection>
    {/each}
    {#if watches.data?.reads.length}
      <SettingsSection title="Reads by scripts">
        {#each watches.data.reads as service (service.service)}
          <SettingsRow label={service.name} description={describe_reads(service)}>
            {#snippet lead()}<ServiceIcon service={service.service} name={service.name} />{/snippet}
          </SettingsRow>
        {/each}
      </SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>
