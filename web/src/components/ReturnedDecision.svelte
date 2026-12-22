<script lang="ts">
  import type { ReturnedDecision } from "../lib/review/contracts";
  import { DECIDED_ALREADY, NOT_MADE } from "../lib/review/decisionWords";

  // A decision that did not count, where no box can take its note: the proposal was decided
  // already. The note is a quote, and the reason stands under it.
  let { decision }: { decision: ReturnedDecision } = $props();
</script>

<div data-decision-returned>
  {#if decision.command.message?.trim()}<p class="note">{decision.command.message}</p>{/if}
  <p class="reason" role="status"><b>{NOT_MADE[decision.command.decision]}.</b> {DECIDED_ALREADY}</p>
</div>

<style>
  .note { max-height:192px; margin:0; padding-left:var(--space-3); overflow:auto; border-left:var(--border-strong) solid rgb(var(--lift-rgb) / 14%); color:var(--tone-secondary); white-space:pre-wrap; overflow-wrap:anywhere; }
  .reason { margin:var(--space-3) 0 0; font-size:var(--type-small); line-height:18px; color:var(--tone-secondary); }
  .reason b { font-weight:500; color:var(--tone-primary); }
</style>
