<script lang="ts">
  /** One line of work: it waits its turn, runs, is done or stopped. */
  import type { Snippet } from "svelte";
  import StageMark from "../StageMark.svelte";

  let { state, children }: { state: "waits" | "runs" | "done" | "stopped"; children: Snippet } = $props();
</script>

<div class="line" data-state={state}>
  <span class="mark" aria-hidden="true">
    {#if state === "runs"}<StageMark state="current-running" />
    {:else if state === "done"}<svg viewBox="0 0 16 16"><path d="m4 8.4 2.7 2.7 5.3-6" /></svg>
    {:else}<i></i>{/if}
  </span>
  <span>{@render children()}</span>
</div>

<style>
  .line { display: flex; align-items: flex-start; gap: 10px; padding: 5px 0; color: var(--tone-strong); font: 15px/22px var(--font-ui); transition: color var(--timing-state-duration) var(--timing-ease); }
  .line[data-state="waits"] { color: var(--tone-tertiary); }
  .line[data-state="stopped"] { color: var(--accent-error); }
  .mark { flex: none; display: grid; place-items: center; width: 18px; height: 18px; margin-top: 2px; border-radius: var(--radius-pill); }
  [data-state="done"] .mark { background: var(--tone-strong); color: var(--office-wall); }
  svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
  i { width: 5px; height: 5px; border-radius: var(--radius-pill); background: currentColor; }
</style>
