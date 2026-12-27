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
  import ScheduleRow from "./ScheduleRow.svelte";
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
        {#each group.schedules as row (row.id ?? row.name)}
          {@const zone = row.timing.zone}
          {@const place = zone.split("/").at(-1)?.replaceAll("_", " ")}
          {@const frequency = "once" in row.timing.repeat ? row.timing.repeat.once + " at " + row.timing.times[0] : cadence(row.timing)}
          {@const next = row.paused ? "Off" : row.next_at === null ? "No further runs" : "Next: " + when(row.next_at, zone)}
          {@const last = row.last_at === null ? null : when(row.last_at, zone, "date") + ", " + outcome(row) + " · 0¢"}
          {@const failed = row.result === "failed"}
          <ScheduleRow kind={row.kind} id={row.id} label={row.name} tag={row.kind === "wake" ? "Manager wake" : "Worker"}
            on={!row.paused} done={!row.paused && row.next_at === null} {zone} times={row.timing.times}
            description={[`${frequency}, ${place}`, next, !failed && last].filter(Boolean).join(" · ")}
            problem={failed ? last : null} />
        {/each}
        {#each group.charts ?? [] as chart (chart.id)}
          {@const last = chart.last_at === null ? "No reading yet" : [when(chart.last_at, chart.zone, "date"), chart.result, "0¢"].filter(Boolean).join(" · ")}
          <ScheduleRow kind="chart" id={chart.id} revision={chart.revision} label={chart.name} tag="Chart" on={chart.on}
            zone={chart.zone} times={[chart.local_time]}
            description={[chart.ticket_title, `Daily at ${chart.local_time}, ${chart.zone}`, !chart.on && "Off", !chart.failed && last].filter(Boolean).join(" · ")}
            problem={chart.failed ? last : null} />
        {/each}
      </SettingsSection>
    {:else}
      <SettingsSection first><p class="settings-none">No schedules are set up.</p></SettingsSection>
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
