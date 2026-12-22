<script lang="ts">
  /** The mark and Approve or Finish, in the middle of the room that the longer word takes. */
  import type { Snippet } from "svelte";
  import { approvalWords } from "../../../server/tickets/logic/status_presentation";
  let { ends, children }: { ends: boolean; children: Snippet } = $props();
</script>

<span class="approve-word"><span>{@render children()}{approvalWords(ends).action}</span><span class="room" aria-hidden="true">{@render children()}{approvalWords(!ends).action}</span></span>

<style>
  .approve-word { display:inline-grid; justify-items:center; }
  .approve-word > span { grid-area:1 / 1; display:inline-flex; align-items:center; gap:var(--button-gap); }
  .approve-word > .room { visibility:hidden; }
</style>
