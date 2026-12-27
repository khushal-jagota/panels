<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSwitch from "./SettingsSwitch.svelte";
  import { createOptimisticSwitch, toggleOptimistically } from "../../lib/settings/optimisticSwitch";

  let { label, tag, description, lead, problem = null, rowId, actions, after, checked, disabled = false, save, switchLabel = label, failureText = "Could not save. Regular Staff did not change this setting.", danger = false }: {
    label: string;
    tag?: string;
    danger?: boolean;
    description?: string | Snippet;
    lead?: Snippet;
    /** What is wrong with the thing itself. A failed save shows in its place. */
    problem?: string | null;
    rowId?: string;
    actions?: Snippet;
    after?: Snippet;
    disabled?: boolean;
    checked: boolean;
    save: (next: boolean) => Promise<unknown>;
    switchLabel?: string;
    failureText?: string;
  } = $props();

  const switchState = $state(createOptimisticSwitch(untrack(() => checked)));
  let pending = 0;
  // A new saved value moves the switch, unless a press is still saving. Ending a save does
  // not, so the switch does not flick back while the page's read catches up.
  $effect.pre(() => { const saved = checked; if (pending === 0) switchState.shown = saved; });

  async function toggle(next: boolean): Promise<void> {
    pending += 1;
    try { await toggleOptimistically(switchState, next, save, failureText, () => checked); }
    finally { pending -= 1; }
  }
</script>

<SettingsRow {label} {tag} {description} {lead} {rowId} {actions} {after} {danger} error={switchState.error ?? problem}>
  {#snippet control()}<SettingsSwitch {disabled} checked={switchState.shown} label={switchLabel} onchange={next => void toggle(next)} />{/snippet}
</SettingsRow>
