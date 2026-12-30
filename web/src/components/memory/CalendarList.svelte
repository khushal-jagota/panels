<script lang="ts">
  import { onMount } from "svelte";
  import type { MemoryCalendar } from "../../../../server/memory_sources/contracts";
  import { changeSources, readCalendars } from "../../lib/memory/sources";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";

  let { accountId }: { accountId: string } = $props();
  let calendars = $state.raw<MemoryCalendar[] | null>(null);
  let all = $state(false);
  let picked = $state<string[]>([]);
  let saving = $state(false);
  let error = $state("");

  async function read(): Promise<void> {
    error = "";
    try {
      const result = await readCalendars(accountId);
      calendars = result.calendars;
      all = result.all;
      picked = calendars.filter(c => c.chosen).map(c => c.id);
    } catch (problem) { error = errorMessage(problem); }
  }
  onMount(() => void read());

  async function save(next: "all" | string[]): Promise<void> {
    saving = true;
    error = "";
    try {
      await changeSources({ account_id: accountId, calendars: next });
      all = next === "all";
      picked = next === "all" ? (calendars ?? []).map(c => c.id) : next;
    } catch (problem) { error = errorMessage(problem); }
    finally { saving = false; }
  }
  function toggle(id: string): void {
    const next = picked.includes(id) ? picked.filter(value => value !== id) : [...picked, id];
    if (next.length) void save(next);
    else error = "To stop reading all calendars, turn off learning for this account.";
  }
</script>

{#if error}<p role="alert">{error}</p>{/if}
{#if calendars}
  <label>
    <input type="checkbox" checked={all} disabled={saving || !calendars.length}
      onchange={(event) => { event.currentTarget.checked = all; void save(all ? picked : "all"); }} />
    All calendars, including new ones
  </label>
  <div class="calendars" role="group" aria-label="Calendars">
    {#each calendars as calendar (calendar.id)}
      <label>
        <input type="checkbox" checked={picked.includes(calendar.id)} disabled={saving}
          onchange={(event) => { event.currentTarget.checked = picked.includes(calendar.id); toggle(calendar.id); }} />
        <span>{calendar.name}{calendar.primary ? " (main)" : ""}</span>
      </label>
    {:else}
      <p>No readable calendars found.</p>
    {/each}
  </div>
  <p>Changes save as you go. Events already in memory stay there.</p>
{:else if error}
  <Button onclick={() => void read()}>Try again</Button>
{:else}
  <RowSkeletons rows={4} label="Loading calendars…" />
{/if}

<style>
  label { display:flex; align-items:center; gap:var(--space-2); min-height:42px; font-size:var(--type-row); color:var(--tone-primary); cursor:pointer; }
  input { flex:none; width:18px; height:18px; accent-color:var(--button-primary-fill); }
  span { overflow-wrap:anywhere; }
  .calendars { max-height:288px; overflow:auto; border-top:var(--border-hairline) solid var(--border-color); }
  p { color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.45; }
  [role="alert"] { color:var(--accent-error); }
</style>
