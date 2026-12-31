<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { automationGroups, scheduleTime } from "../../lib/settings/automation";
  import { outcome, when, schedule_status } from "../../../../server/schedules/logic/display";
  import { describe_reads } from "../../../../server/watches/logic/display";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import ScheduleRow from "./ScheduleRow.svelte";
  import ScriptRow from "./ScriptRow.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";

  let now = $state(Date.now() / 1000);
  $effect(() => {
    const timer = setTimeout(() => now = Date.now() / 1000, Math.ceil((60 - now % 60) * 1000));
    return () => clearTimeout(timer);
  });
  const schedules = createQuery(() => queries.schedules());
  const watches = createQuery(() => queries.watches());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const groups = $derived(automationGroups(schedules.data ?? [], watches.data?.groups ?? []));
</script>

<SettingsPage title="Schedules">
  <!-- The array reads both answers: the query library announces only what was read. -->
  <SettingsRead error={schedules.error ?? watches.error} hasData={[schedules.data, watches.data].every((data) => data !== undefined)}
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
          {@const once = "once" in row.timing.repeat ? row.timing.repeat.once : undefined}
          {@const status = schedule_status(row, now)}
          {@const waiting = row.manager_state && (row.paused || row.next_at !== null)}
          {@const next = waiting ? null : status ?? ("Next on " + when(row.next_at!, zone) + ".")}
          {@const last = row.last_at === null ? null : "Last run on " + when(row.last_at, zone, "date")}
          {@const failed = row.result === "failed"}
          {@const result = row.result === "skipped" ? "Skipped" : outcome(row)}
          <ScheduleRow kind={row.kind} id={row.id} label={row.name} tag={row.kind === "wake" ? "Reminder" : "Worker"}
            on={!row.paused} done={!row.paused && row.next_at === null} {zone} times={row.timing.times} {once}
            description={scheduleTime(row.timing) + (waiting ? ". " + status : failed ? "" : ". " + (result || "No runs yet"))}
            details={[next, waiting && !failed && result && result + ".", last && last + ".", row.reason].filter(Boolean).join(" ")}
            problem={failed ? "Failed" : null} />
        {/each}
        {#each group.charts ?? [] as chart (chart.id)}
          {@const last = chart.last_at === null ? null : "Last update on " + when(chart.last_at, chart.zone, "date")}
          <ScheduleRow kind="chart" id={chart.id} revision={chart.revision} label={chart.name} tag="Chart" on={chart.on}
            zone={chart.zone} times={[chart.local_time]}
            description={scheduleTime({ zone: chart.zone, times: [chart.local_time], repeat: { daily: true } }) + (chart.failed ? "" : ". " + (chart.result ?? "No reading yet"))}
            details={[chart.ticket_title, last].filter(Boolean).join(". ")}
            problem={chart.failed ? chart.result : null} />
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
