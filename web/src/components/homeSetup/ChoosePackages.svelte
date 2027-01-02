<script lang="ts">
  /** Managers are hired at Continue, so a second press on Hire takes the choice back. */
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import PackageCard from "../packages/PackageCard.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";

  let { chosen = $bindable(), onback, ondone }: { chosen: string[]; onback: () => void; ondone: (ids: string[]) => Promise<void> } = $props();
  const packages = createQuery(() => queries.packages());
  const all = $derived(packages.data?.packages ?? []);
  const shown = $derived(all.filter(entry => entry.official));
  const any = $derived(chosen.length > 0 || shown.some(entry => entry.added_manager_id !== null));

  let continuing = $state(false);
  let problem = $state<string | null>(null);
  async function next(): Promise<void> {
    continuing = true;
    problem = null;
    try { await ondone(shown.filter(entry => entry.added_manager_id === null && chosen.includes(entry.id)).map(entry => entry.id)); }
    catch (cause) { problem = errorMessage(cause); }
    continuing = false;
  }
</script>

<OfficeStep name="packages" title="Hire Managers." lead="Each Manager knows one kind of work. Choose who to hire, then press Continue." {onback} wide>
  <div class="packages" class:one={shown.length === 1}>
    {#each shown as entry (entry.id)}
      {@const added = entry.added_manager_id !== null}
      {@const on = added || chosen.includes(entry.id)}
      <PackageCard id={entry.id} {entry} official added={on}>
        {#snippet action()}
          <Button aria-pressed={on} aria-label={`${added ? "Hired" : on ? "Selected" : "Hire"} ${entry.title}`} disabled={added || continuing}
            onclick={() => { chosen = on ? chosen.filter(id => id !== entry.id) : [...chosen, entry.id]; }}>
            {#if on}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9" /></svg>{added ? "Hired" : "Selected"}{:else}Hire{/if}
          </Button>
        {/snippet}
      </PackageCard>
    {/each}
  </div>
  {#snippet buttons()}
    {#if packages.error && !packages.data}<Button onclick={() => void packages.refetch()}>Try again</Button>{/if}
    <Button variant={any ? "primary" : "secondary"} disabled={continuing || packages.isPending} onclick={() => void next()}>{any ? "Continue" : "Skip"}</Button>
    {#if all.length > shown.length}<span>There are more in Settings.</span>{/if}
    {#if problem ?? (packages.error && !packages.data)}<p class="office-problem" role="alert">{problem ?? errorMessage(packages.error)}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .packages { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); --page-card-fill: var(--surface-1); display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .one { grid-template-columns: minmax(0, 320px); }
  .one :global(.package-card) { --picture-height: 160px; }
  svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  span { color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
</style>
