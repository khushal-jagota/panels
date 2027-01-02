<script lang="ts">
  /* `#/docs` alone. It leads to the page that was open last, or else to the first one. */
  import ErrorLine from "../../components/ErrorLine.svelte";
  import { createQuery } from "../createQuery";
  import { replacePage } from "../pageMove/travel.svelte";
  import { address_of } from "../things";
  import { lastPlace, NOTEBOOK } from "./place";
  import { treeQuery } from "./queries";
  import { treeOf } from "./tree";

  const last = lastPlace();
  const pages = createQuery(() => ({ ...treeQuery({ open: [], down_to: null }), enabled: last === NOTEBOOK }));
  const first = $derived(pages.data && treeOf(pages.data, []).inside(null)[0]);
  $effect(() => {
    if (last !== NOTEBOOK) replacePage(last);
    else if (first) replacePage(address_of({ kind: "page", id: first.id }));
  });
</script>

{#if pages.error}<ErrorLine error={pages.error} />{/if}
