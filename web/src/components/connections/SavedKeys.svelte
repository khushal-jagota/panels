<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import AddKeyRow from "./AddKeyRow.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";
  import SavedKeyRow from "./SavedKeyRow.svelte";

  /* The "Keys" part of the Connections page. It shows names, never a saved value. */
  const keys = createQuery(() => queries.savedKeys());
</script>

{#if keys.isError && !keys.data}
  <div class="note" role="alert"><span>Could not load your keys.</span><Button disabled={keys.isFetching} onclick={() => void keys.refetch()}>Try again</Button></div>
{:else if !keys.data}
  <RowSkeletons rows={2} icon label="Loading your keys…" />
{:else}
  {#each keys.data as saved (saved.id)}<SavedKeyRow {saved} />{/each}
{/if}
<AddKeyRow />

<style>
  .note { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); min-height:42px; padding:0 var(--space-4); font-size:var(--type-row); color:var(--tone-tertiary); }
</style>
