<script lang="ts">
  import type { SavedSkill } from "../../../../server/skills/personal_contracts";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import DangerButton from "../connections/DangerButton.svelte";
  import ExpandingRow from "../connections/ExpandingRow.svelte";
  import SkillIcon from "./SkillIcon.svelte";
  import SkillText from "./SkillText.svelte";

  let { item, onchange }: { item: SavedSkill; onchange: (saved: SavedSkill | null) => void } = $props();
  let draft = $state<Pick<SavedSkill, "description" | "body" | "revision"> | null>(null);
  let busy = $state(false);
  let problem = $state<string | null>(null);

  async function change() {
    busy = true;
    problem = null;
    const url = `/api/personal-skills/${encodeURIComponent(item.name)}`;
    try {
      if (draft) {
        const saved = await mutateJson<SavedSkill>(url, { method: "PATCH", body: draft });
        draft = null;
        onchange(saved);
      } else {
        await mutateJson(url, { method: "DELETE", body: { revision: item.revision } });
        onchange(null);
      }
    } catch (cause) { problem = errorMessage(cause); }
    finally { busy = false; }
  }
</script>

<ExpandingRow rowId={`saved-skill:${item.name}`} name={item.name} meta={item.computer}>
  {#snippet icon()}<SkillIcon />{/snippet}
  {#if draft}
    <form class="settings-form" onsubmit={event => { event.preventDefault(); void change(); }}>
      <label class="settings-field">When to use it<textarea class="settings-input" rows="2" disabled={busy} bind:value={draft.description}></textarea></label>
      <label class="settings-field">Instructions<textarea class="settings-input settings-input--code" spellcheck="false" disabled={busy} bind:value={draft.body}></textarea></label>
      <div class="settings-actions">
        <Button type="submit" variant="primary" disabled={busy || !draft.description.trim() || !draft.body.trim()}>{busy ? "Saving…" : "Save"}</Button>
        <Button variant="ghost" disabled={busy} onclick={() => { draft = null; problem = null; }}>Cancel</Button>
      </div>
    </form>
  {:else}
    <SkillText text={item.text} files={item.files} />
    <div class="settings-actions">
      <Button disabled={busy} onclick={() => { draft = { description: item.description, body: item.body, revision: item.revision }; problem = null; }}>Edit</Button>
      <DangerButton label="Remove" question="Remove for every agent?" busy={busy ? "Removing…" : null} onconfirm={() => void change()} />
    </div>
  {/if}
  {#if problem}<p role="alert">{problem}</p>{/if}
</ExpandingRow>

<style>
  .settings-actions { justify-content:space-between; margin-top:var(--space-3); }
  form .settings-actions { justify-content:start; margin:0; }
  .settings-input { background:var(--surface-recessed); }
  .settings-input--code { min-height:220px; }
  p { color:var(--accent-error); font-size:var(--type-small); }
</style>
