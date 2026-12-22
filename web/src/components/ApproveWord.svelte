<script lang="ts">
  /** Approve or Finish. Both words take the room, so nothing moves when the word changes. */
  import { approvalWords } from "../../../server/tickets/logic/status_presentation";
  let { ends }: { ends: boolean } = $props();
</script>

<span class="approve-word"><span>{approvalWords(ends).action}</span><span class="room" aria-hidden="true">{approvalWords(!ends).action}</span></span>

<style>
  .approve-word { display:inline-grid; text-align:left; }
  .approve-word > span { grid-area:1 / 1; }
  .room { visibility:hidden; }
</style>
