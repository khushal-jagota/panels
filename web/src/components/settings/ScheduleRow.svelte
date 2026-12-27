<script lang="ts">
  import type { Snippet } from "svelte";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import Button from "../Button.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  let { kind, id, revision, label, tag, description, problem, on, done, times, zone, minutes, extra }: {
    kind: "wake" | "ticket" | "script" | "chart";
    id?: string;
    revision?: number;
    label: string;
    tag: string;
    description: string;
    problem?: string | null;
    on: boolean;
    done?: boolean;
    times?: string[];
    zone?: string;
    minutes?: number;
    extra?: Snippet;
  } = $props();

  const rowId = $derived(kind + ":" + id);
  let draft = $state<{ times?: string[]; minutes?: number; revision?: number } | null>(null);
  let saving = $state(false);
  let error = $state<string | null>(null);

  function change(update: { on: boolean } | { times?: string[]; every_minutes?: number }, expected = revision) {
    return mutateJsonAndWaitForScreen("/api/schedules/edit/control", {
      method: "POST", body: { kind, id, revision: expected, ...update }
    });
  }

  async function save(): Promise<void> {
    if (!draft || saving) return;
    saving = true;
    error = null;
    try {
      await change({ times: draft.times, every_minutes: draft.minutes }, draft.revision);
      draft = null;
    } catch (cause) {
      error = saveFailureText(cause, "Could not save this time.", "form");
    } finally { saving = false; }
  }
</script>

{#if done || !id}
  <SettingsRow {label} {tag} {rowId} {description} error={problem} actions={extra} />
{:else}
  <SettingsSwitchRow {label} {tag} {rowId} {description} {problem} checked={on} disabled={draft !== null}
    save={on => change({ on })} failureText="Could not save this schedule.">
    {#snippet actions()}
      {#if !draft}
        <Button variant="ghost" aria-label={"Edit " + label} onclick={() => {
          error = null;
          draft = { times: times ? [...times] : undefined, minutes: times ? undefined : minutes, revision };
        }}>Edit</Button>
        {@render extra?.()}
      {/if}
    {/snippet}
    {#snippet after()}
      {#if draft}
        <form aria-label={"Edit " + label} onsubmit={event => { event.preventDefault(); void save(); }}>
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
  form, label { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); color:var(--tone-secondary); font-size:var(--type-small); }
  input { padding:var(--space-2); color:var(--tone-primary); background:var(--surface-input); border:var(--border-hairline) solid var(--border-input); border-radius:var(--radius-sm); font:inherit; }
  input[type=number] { width:9ch; }
  [role=alert] { color:var(--accent-error); font-size:var(--type-small); }
</style>
