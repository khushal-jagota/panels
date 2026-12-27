<script lang="ts">
  /** Draws each state's mark, for the sidebar, the rows and headings of a Manager page, and a Ticket's stages. */
  import type { Snippet } from "svelte";
  import DestinationIcon from "./DestinationIcon.svelte";
  import StageMark from "./StageMark.svelte";
  import PairedIcon from "./PairedIcon.svelte";
  import type { RailMarkKind } from "../lib/railMark";

  let { kind, name, conversationId, activity }: {
    kind?: RailMarkKind | "waiting" | "blocked" | null;
    /** Without a name the mark is a picture beside words that already say its state. */
    name?: string;
    conversationId?: string | null;
    /** The live mark of a conversation. A heading has none, so its ring stands still. */
    activity?: Snippet;
  } = $props();
  const label = $derived(name ? { role: "img", "aria-label": name } : { "aria-hidden": true as const });
</script>

<span class="rail-mark" class:rail-mark--still={!activity} data-rail-mark={kind}>
  {#if kind === "review" || kind === "agent_review"}
    <span class={`conversation-signal-marks rail-mark-icon ${kind === "review" ? "rail-mark-icon--yours" : "rail-mark-icon--agent"}`} {...label} data-approval-mark={kind === "review" ? "owner" : "agent"} data-conversation-id={conversationId ?? undefined}><DestinationIcon name="review" /></span>
  {:else if kind === "waiting"}
    <span class="rail-mark-icon rail-mark-icon--waiting" {...label}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7.75" /><path d="M12 7.75V12l2.75 1.75" /></svg></span>
  {:else if kind === "paired"}
    <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--yours" {...label}><PairedIcon /></span>
  {:else if kind === "errored"}
    <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--errored" {...label}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25" /><path d="M12 7.75v4.75" /><path d="M12 16.1v.05" /></svg></span>
  {:else if kind === "blocked"}
    <span class="rail-mark-blocked" {...label}></span>
  {:else if kind === "answer"}
    <span class="conversation-signal-marks rail-mark-icon" data-conversation-id={conversationId ?? undefined}><StageMark state="current-awaiting-approval" {...label} /></span>
  {:else if activity}
    {@render activity()}
  {:else if kind === "working"}
    <StageMark state="current-running" {...label} />
  {/if}
  {#if name}<span class="rail-mark-name" aria-hidden="true">{name}</span>{/if}
</span>

<style>
  .rail-mark { position:relative; display:flex; align-items:center; justify-content:center; width:14px; height:var(--rail-row-line); }
  .rail-mark-icon { display:inline-flex; align-items:center; justify-content:center; flex:none; }
  .rail-mark-icon :global(svg) { width:14px; height:14px; stroke-width:1.8; }
  .rail-mark-icon--yours :global(svg), .rail-mark-icon--errored :global(svg) { stroke-width:2.4; }
  .rail-mark { --rail-mark-yours-shown:var(--rail-mark-yours, var(--accent-bright)); }
  :global([data-ticket-id]:is(:hover, :focus-visible, [aria-current="page"])) .rail-mark { --rail-mark-yours-shown:var(--rail-mark-yours-lit, var(--accent-bright)); }
  .rail-mark :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  .rail-mark--still :global(.stage-mark--current-running) { animation:none; }
  .rail-mark-blocked { width:var(--space-2); height:var(--space-2); border-radius:var(--radius-pill); background:var(--accent-error); }
  .rail-mark-icon--yours { color:var(--rail-mark-yours-shown, var(--accent-bright)); }
  .rail-mark-icon--errored { color:var(--accent-error); }
  .rail-mark-icon--waiting { color:var(--tone-tertiary); }
  .rail-mark-icon--agent { color:var(--rail-tone-label); }
  .rail-mark-name { position:absolute; right:-6px; bottom:calc(100% + 4px); z-index:5; white-space:nowrap; padding:4px 8px; border-radius:6px; background:var(--surface-raised); box-shadow:var(--rail-preview-shadow); color:var(--rail-tone-bright); font-size:12px; font-weight:var(--weight-body); line-height:16px; opacity:0; pointer-events:none; transition:opacity var(--motion-fast) var(--motion-ease); }
  /* With a mouse it looks like the one tooltip (Tooltip.svelte). */
  @media (hover:hover) and (pointer:fine) {
    .rail-mark-name { max-width:var(--tooltip-width); border-radius:var(--tooltip-radius); background:var(--popover-fill); box-shadow:var(--tooltip-shadow); color:var(--tone-primary); font:var(--weight-small) var(--type-small)/18px var(--font-ui); }
  }
  .rail-mark:hover .rail-mark-name { opacity:1; transition-delay:var(--rail-mark-name-delay); }
  .rail-mark:has(:global([data-machine-activity-unknown="true"])) .rail-mark-name, :global([data-has-preview]) .rail-mark-name { display:none; }
</style>
