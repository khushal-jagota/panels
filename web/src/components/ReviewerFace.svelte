<script lang="ts">
  /** The face of one Reviewer choice, by its value (lib/ceilingHolder). None is a short dash in the
   *  same room, so the names of a list line up. The name always stands beside it, so it is decoration. */
  import { agentReviewerChoice, isAgentValue } from "../lib/ceilingHolder";
  import AgentMark from "./AgentMark.svelte";
  import FeltAvatar from "./avatars/FeltAvatar.svelte";
  import UserAvatar from "./avatars/UserAvatar.svelte";

  let { value, size = 20 }: { value: string; size?: number } = $props();
</script>

{#if value === "none"}
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10h10" /></svg>
{:else if value === "owner"}
  <UserAvatar {size} />
{:else if isAgentValue(value)}
  <AgentMark backend={agentReviewerChoice(value)?.backend_key ?? ""} size={size * .75} room={size} />
{:else if value !== "open"}
  <FeltAvatar owner={value === "chief" ? { kind: "chief" } : { kind: "manager", id: value }} {size} role="still" />
{/if}

<style>
  svg { flex:none; color:var(--tone-secondary); fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; }
</style>
