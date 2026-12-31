<script lang="ts">
  import { visibleSpinner } from "../../lib/visibleSpinner";
  import type { Snippet } from "svelte";
  import ItemIcon from "./items/ItemIcon.svelte";

  let {
    mark = null,
    turning = true,
    align = "start",
    children,
    actions,
    below,
    ...attributes
  }: {
    mark?: "spinner" | "dot" | "failure" | "waiting" | "check" | "clock" | "stop" | "info" | "compact" | "model" | null;
    turning?: boolean;
    align?: "start" | "end" | "center";
    children: Snippet;
    actions?: Snippet;
    below?: Snippet;
    role?: "status" | "alert" | "separator";
    title?: string;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();
</script>

<!-- Svelte turns whitespace between markup parts into text, so the system line's markup must
     have none or its text gains spaces. -->
<div
  class="cv-system-line cv-system-line--{align}"
  data-conversation-system-line={align}
  {...attributes}
><div class="cv-system-line-row">{#if mark !== null}<span class="cv-system-line-mark" aria-hidden="true" data-conversation-system-mark={mark}>{#if mark === "spinner"}<span class="cv-system-line-spinner" class:is-turning={turning} use:visibleSpinner={turning} data-conversation-live-mark></span>{:else if mark === "dot" || mark === "failure" || mark === "waiting"}<span class="cv-system-line-dot" class:is-failure={mark === "failure"} class:is-waiting={mark === "waiting"}></span>{:else}<ItemIcon name={mark} size={mark === "check" ? 14 : 16} />{/if}</span>{/if}<span class="cv-system-line-words">{@render children()}</span>{#if actions}<span class="cv-system-line-actions">{@render actions()}</span>{/if}</div>{#if below}{@render below()}{/if}</div>

<style>
  .cv-system-line {
    position: relative;
    display: grid;
    min-width: 0;
    max-width: 100%;
    color: var(--cv-system-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    font-weight: var(--cv-weight-body);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .cv-system-line--start { align-self: flex-start; justify-items: start; text-align: start; }
  .cv-system-line--end { align-self: flex-end; justify-items: end; text-align: end; }
  .cv-system-line--center { align-self: center; justify-items: center; text-align: center; }
  .cv-system-line-row {
    display: flex;
    align-items: flex-start;
    column-gap: var(--cv-s2);
    min-width: 0;
    max-width: 100%;
  }
  .cv-system-line-words { min-width: 0; }
  .cv-system-line-mark {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--cv-mark-slot);
    height: var(--cv-leading-meta);
  }
  .cv-system-line-dot {
    display: block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--cv-system-ink);
  }
  .cv-system-line-dot.is-failure { background: var(--cv-failure-ink); }
  .cv-system-line-dot.is-waiting { background: var(--cv-accent); }
  .cv-system-line-mark { color: var(--cv-system-ink); }
  .cv-system-line-spinner {
    box-sizing: border-box;
    width: 12px;
    height: 12px;
    border-radius: var(--cv-r-pill);
    border: 2px solid var(--cv-spinner-track);
    border-top-color: var(--cv-t2);
    transform: rotate(35deg);
  }
  .cv-system-line-spinner.is-turning { animation: regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .cv-system-line-actions {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: var(--cv-s4);
    margin-inline-start: var(--cv-s2);
  }
  /* Actions are text on the line: no fill, no pill, #d0d0d0, brighter on hover. A "…" button and
     the rows of its menu have their own look, so these rules leave them alone. */
  .cv-system-line-actions :global(button:not([aria-haspopup], [role="menuitem"])) {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 0;
    height: auto;
    padding: 2px 0;
    margin-block: -2px;
    border: 0;
    border-radius: 0;
    background: none;
    color: var(--cv-system-action-ink);
    font: inherit;
    cursor: pointer;
  }
  .cv-system-line-actions :global(button:hover:not(:disabled, [aria-haspopup], [role="menuitem"])) { background: none; color: var(--cv-hover-ink); }
  .cv-system-line-actions :global(button:focus-visible:not([aria-haspopup], [role="menuitem"])) {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: 2px;
    border-radius: var(--cv-r-sm);
  }
  .cv-system-line-actions :global(button:disabled:not([aria-haspopup], [role="menuitem"])) { color: var(--cv-system-ink); cursor: default; }
  @media (prefers-reduced-motion: reduce) {
    .cv-system-line-spinner.is-turning { animation: none; }
  }
</style>
