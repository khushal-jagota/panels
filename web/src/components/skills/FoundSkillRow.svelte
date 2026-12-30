<script lang="ts">
  import type { SavedSkill } from "../../../../server/skills/personal_contracts";
  import { type SkillChoice, source } from "../../lib/personalSkills.svelte";
  import Button from "../Button.svelte";
  import ExpandingRow from "../connections/ExpandingRow.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import SkillIcon from "./SkillIcon.svelte";
  import SkillText from "./SkillText.svelte";

  let { choice, onsaved }: { choice: SkillChoice; onsaved?: (item: SavedSkill) => void } = $props();
  let row: ExpandingRow;
  const item = $derived(choice.shown);
  const versions = $derived(choice.saved ? [...choice.versions, choice.saved] : choice.versions);
  const meta = $derived(choice.saved ? "You have another version"
    : versions.length > 1 ? `${versions.length} versions, ${choice.versions.map(v => v.computer).join(" and ")}`
    : choice.versions[0]!.error ?? source(choice.versions[0]!));

  $effect(() => { if (choice.picked || choice.problem) row.expand(); });
  function preview(_node: HTMLElement) { void choice.show(); }
  async function copy() {
    const saved = await choice.copy();
    if (saved) onsaved?.(saved);
  }
</script>

<ExpandingRow bind:this={row} rowId={`found-skill:${choice.name}`} name={choice.name} {meta}>
  {#snippet icon()}<SkillIcon />{/snippet}
  {#snippet end()}
    {#if choice.copied}
      <span class="copied">Copied</span>
    {:else if !onsaved && choice.simple}
      <input type="checkbox" aria-label={`Bring ${choice.name}`} checked={choice.picked} onchange={event => choice.pick(event.currentTarget.checked)} />
    {/if}
  {/snippet}
  <div class="stack" use:preview>
    {#if versions.length > 1}
      <div class="versions" role="group" aria-label={`Version of ${choice.name}`}>
        {#each versions as version}
          <Button variant={item === version ? "secondary" : "ghost"} aria-pressed={item === version}
            disabled={choice.copying} onclick={() => void choice.show(version)}>
            {"id" in version ? source(version) : "Yours"}
          </Button>
        {/each}
      </div>
    {/if}
    {#if "id" in item}<p>{source(item)}</p>{/if}
    {#if choice.reading}<RowSkeletons rows={2} label="Reading skill…" />
    {:else if choice.text !== undefined}<SkillText text={choice.text} files={item.files} />{/if}
    {#if choice.problem}<p class="problem" role="alert">{choice.problem}</p>{/if}
    <div class="actions">
      {#if !("id" in item)}<p>Your staff use this one.</p>
      {:else if choice.problem && choice.text === undefined && !item.error}
        <Button onclick={() => void choice.show()}>Try again</Button>
      {:else if choice.text !== undefined && !choice.copied}
        {#if onsaved}
          <Button variant="primary" disabled={!choice.ready} onclick={() => void copy()}>
            {choice.copying ? "Copying…" : choice.problem ? "Try again" : choice.saved ? "Replace yours" : "Copy"}
          </Button>
        {:else if !choice.simple}
          <label><input type="checkbox" checked={choice.picked} onchange={event => choice.pick(event.currentTarget.checked)} />
            {choice.saved ? "Replace yours" : "Bring this version"}
          </label>
        {/if}
      {/if}
    </div>
  </div>
</ExpandingRow>

<style>
  .stack { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); }
  .versions { display:flex; flex-wrap:wrap; gap:var(--space-1); }
  .versions :global(.button) { max-width:100%; min-height:var(--button-height); height:auto; white-space:normal; overflow-wrap:anywhere; }
  .actions:empty { display:none; }
  p, .copied { margin:0; font-size:var(--type-small); color:var(--tone-tertiary); overflow-wrap:anywhere; }
  .copied { padding-right:var(--space-4); }
  .problem { color:var(--accent-error); }
  label { display:flex; align-items:center; gap:var(--space-2); font:var(--type-row)/1.5 var(--font-ui); cursor:pointer; }
  input { flex:none; width:19px; height:19px; margin:0 var(--space-4) 0 0; accent-color:var(--tone-strong); cursor:pointer; }
  label input { margin:0; }
</style>
