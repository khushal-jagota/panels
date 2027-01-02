<script lang="ts">
  /* A view puts this anywhere in itself. It draws nothing there: the place that shows the view takes it. */
  import { getContext, type Snippet } from "svelte";
  import type { PageMenuEntry } from "../pageHeader/contracts";
  import { THING_PLACE, type ThingPlace } from "./place";

  let { controls, menu = [], noMessageBox = false }: {
    /** Buttons for the top line. */
    controls?: Snippet;
    /** Groups for the menu of the page, before "Open in new tab" and "Copy link". */
    menu?: PageMenuEntry[][];
    /** The view has a message box of its own, or needs none. */
    noMessageBox?: boolean;
  } = $props();

  const put = getContext<ThingPlace>(THING_PLACE);
  $effect.pre(() => put({ controls, menu, noMessageBox }));
</script>
