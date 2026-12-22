<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { shownReadError } from "../../lib/connectionSign";
  import { cadence, outcome, when } from "../../../../server/schedules/logic/display";
  import SettingsPage from "./SettingsPage.svelte";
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
    {#each schedules.data as group (group.manager_id)}
      <section>
        <h2><FeltAvatar owner={group.manager_id === "chief" ? {kind: "chief"} : {kind: "manager", id: group.manager_id}} size={28} role="still" />{group.manager}</h2>
        <div class="rows">
          {#each group.schedules as row (row.name)}
            {@const zone = row.timing.zone}
            {@const place = zone.split("/").at(-1)?.replaceAll("_", " ")}
            <SettingsRow label={row.name} description={`${row.kind === "wake" ? "Manager wake" : "Ticket"} · ${cadence(row.timing)} · ${place}`}>
              {#snippet control()}
                <div class="when">
                  {row.next_at === null ? "No further runs" : "Next · " + when(row.next_at, zone)}
                  {#if row.last_at !== null}
                    <div class="last" class:failed={row.result === "failed"}>{when(row.last_at, zone, "date")} · {outcome(row)}</div>
                  {/if}
                </div>
              {/snippet}
            </SettingsRow>
          {/each}
        </div>
      </section>
    {:else}
      <p>No Tickets or Manager wakes are scheduled.</p>
    {/each}
  {:else}
    <p>Loading schedules…</p>
  {/if}
</SettingsPage>

<style>
  section + section { margin-top:var(--space-6); }
  h2 { display:flex; align-items:center; gap:var(--space-2); margin:0 0 var(--space-2); font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-primary); }
  .rows { padding:0 var(--space-4); background:var(--surface-2); border-radius:var(--radius-lg); }
  .rows > :global(* + *) { border-top:var(--border-hairline) solid var(--border-color); }
  .rows :global(.settings-row-label) { overflow-wrap:anywhere; }
  .when { max-width:49%; text-align:right; font-size:var(--type-row); color:var(--tone-secondary); font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
  .last { font-size:var(--type-small); color:var(--tone-tertiary); margin-top:var(--space-1); }
  .failed { color:var(--accent-error); }
  p { margin:0; color:var(--tone-secondary); }
  @media(max-width:600px) {
    .rows :global(.settings-row) { flex-direction:column; align-items:flex-start; gap:var(--space-2); }
    .when { max-width:100%; text-align:left; }
  }
</style>
