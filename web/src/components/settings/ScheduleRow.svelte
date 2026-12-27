<script lang="ts">
  import type { Snippet } from "svelte";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import Button from "../Button.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  let { kind, id, revision, label, tag, description, details, problem, on, done, once, times, zone, minutes, extra }: {
    kind: "wake" | "ticket" | "script" | "chart";
    id?: string;
    revision?: number;
    label: string;
    tag: string;
    description: string | Snippet;
    details: string;
    once?: string;
    problem?: string | null;
    on: boolean;
    done?: boolean;
    times?: string[];
    zone?: string;
    minutes?: number;
    extra?: Snippet;
  } = $props();

  const rowId = $derived(kind + ":" + id);
  let expanded = $state(false);
  let draft = $state<{ once?: string; times?: string[]; minutes?: number; revision?: number } | null>(null);
  let saving = $state(false);
  let error = $state<string | null>(null);

  function change(update: { on: boolean } | { once?: string; times?: string[]; every_minutes?: number }, expected = revision) {
    return mutateJsonAndWaitForScreen("/api/schedules/edit/control", {
      method: "POST", body: { kind, id, revision: expected, ...update }
    });
  }

  async function save(): Promise<void> {
    if (!draft || saving) return;
    saving = true;
    error = null;
    try {
      await change({ once: draft.once, times: draft.times, every_minutes: draft.minutes }, draft.revision);
      draft = null;
    } catch (cause) {
      error = saveFailureText(cause, "Could not save this time.", "form");
    } finally { saving = false; }
  }
</script>

{#snippet disclosure()}
  {#if details}
    <Button variant="ghost" aria-expanded={expanded} aria-label={(expanded ? "Hide details for " : "Details for ") + label}
      onclick={() => { expanded = !expanded; }}>{expanded ? "Hide" : "Details"}</Button>
  {/if}
{/snippet}
{#snippet facts()}
  {#if expanded && details}<div class="facts">{details}</div>{/if}
{/snippet}

{#if done || !id}
  <SettingsRow {label} {tag} {rowId} {description} error={problem} after={facts}>
    {#snippet actions()}{@render disclosure()}{@render extra?.()}{/snippet}
  </SettingsRow>
{:else}
  <SettingsSwitchRow {label} {tag} {rowId} {description} {problem} checked={on} disabled={draft !== null}
    save={on => change({ on })} failureText="Could not save this schedule.">
    {#snippet actions()}
      {#if !draft}
        {@render disclosure()}
        <Button variant="ghost" aria-label={"Edit " + label} onclick={() => {
          error = null;
          draft = { once, times: times ? [...times] : undefined, minutes: times ? undefined : minutes, revision };
        }}>Edit</Button>
        {@render extra?.()}
      {/if}
    {/snippet}
    {#snippet after()}
      {@render facts()}
      {#if once && !on && !draft}
        <div class="facts">{kind === "script" ? "If the time has passed, set a new date before turning this on." : "If the time has passed, turning this on skips the run. Edit to set a new date."}</div>
      {/if}
      {#if draft}
        <form aria-label={"Edit " + label} onsubmit={event => { event.preventDefault(); void save(); }}>
          {#if draft.once !== undefined}
            <label>Date <input type="date" required disabled={saving} bind:value={draft.once} /></label>
          {/if}
          {#if draft.times}
            {#each draft.times as _, index}
              <label>{zone} <input type="time" required disabled={saving} bind:value={draft.times[index]} /></label>
            {/each}
          {:else}
            <label>Minutes between checks <input type="number" min="1" step="1" required disabled={saving} bind:value={draft.minutes} /></label>
          {/if}
          <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          <Button variant="ghost" disabled={saving} onclick={() => { draft = null; }}>Cancel</Button>
        </form>
        {#if error}<div role="alert">{error}</div>{/if}
      {/if}
    {/snippet}
  </SettingsSwitchRow>
{/if}

<style>
  .facts { color:var(--tone-secondary); font-size:var(--type-small); line-height:1.45; overflow-wrap:anywhere; }
  form, label { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); color:var(--tone-secondary); font-size:var(--type-small); }
  input { padding:var(--space-2); color:var(--tone-primary); background:var(--surface-input); border:var(--border-hairline) solid var(--border-input); border-radius:var(--radius-sm); font:inherit; }
  input[type=number] { width:9ch; }
  [role=alert] { color:var(--accent-error); font-size:var(--type-small); }
</style>
