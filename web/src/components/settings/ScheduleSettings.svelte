<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { shownReadError } from "../../lib/connectionSign";
  import { cadence, outcome, when } from "../../../../server/schedules/logic/display";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import Button from "../Button.svelte";

  const schedules = createQuery(() => queries.schedules());
</script>

<SettingsPage title="Schedules">
  {#if schedules.isError && shownReadError(schedules.error, schedules.data !== undefined)}
    <ErrorLine error={schedules.error} /><Button onclick={() => schedules.refetch()}>Retry</Button>
  {:else if schedules.data}
    {#each schedules.data as group, index (group.manager_id)}
      <SettingsSection title={group.manager} first={index === 0}>
        {#snippet action()}
          <FeltAvatar owner={group.manager_id === "chief" ? { kind: "chief" } : { kind: "manager", id: group.manager_id }} size={28} role="still" />
        {/snippet}
        {#each group.schedules as row (row.name)}
          {@const zone = row.timing.zone}
          {@const place = zone.split("/").at(-1)?.replaceAll("_", " ")}
          {@const last = row.last_at === null ? null : when(row.last_at, zone, "date") + " · " + outcome(row)}
          <SettingsRow label={row.name} error={row.result === "failed" ? last : null}>
            {#snippet description()}
              {row.kind === "wake" ? "Manager wake" : "Ticket"} · {cadence(row.timing)} · {place}
              {#if last && row.result !== "failed"}<div>{last}</div>{/if}
            {/snippet}
            {#snippet control()}
              <span>{row.next_at === null ? "No further runs" : "Next · " + when(row.next_at, zone)}</span>
            {/snippet}
          </SettingsRow>
        {/each}
      </SettingsSection>
    {:else}
      <p>No Tickets or Manager wakes are scheduled.</p>
    {/each}
  {:else}
    <p>Loading schedules…</p>
  {/if}
</SettingsPage>
