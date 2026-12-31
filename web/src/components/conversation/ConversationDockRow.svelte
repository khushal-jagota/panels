<script lang="ts">
  import KeyMark from "../keyboard/KeyMark.svelte";
  import { IDLE } from "../../../../server/tickets/logic/status_presentation";
  import type { Snippet } from "svelte";
  import { FIRST_COPY, WAITING_FOR_PROGRAM, WAITING_FOR_CHECKS, waitingWords, type DockStatus } from "../../lib/conversation/dockPresentation";
  import type { ConversationLens } from "../../lib/conversation/lens";
  import ConversationLensSwitch from "./ConversationLensSwitch.svelte";
  import SystemLine from "./SystemLine.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";
  let { opened = false, preview = null, status, askBelow = false, lens = $bindable("focus"), notices, onToggle }: {
    opened?: boolean;
    preview?: string | null;
    status: DockStatus;
    askBelow?: boolean;
    lens?: ConversationLens;
    notices?: Snippet;
    onToggle: () => void;
  } = $props();

  const LABELS = { "first-copy": FIRST_COPY, "setting-up": "Setting up", "waiting-for-program": WAITING_FOR_PROGRAM, "running-command": "Running command", working: "Working", "waiting-for-checks": WAITING_FOR_CHECKS, idle: IDLE, offline: "Machine offline" } as const;
  let live = $derived(status.kind === "setting-up" || status.kind === "first-copy" || status.kind === "waiting-for-program" || status.kind === "running-command" || status.kind === "working" || status.kind === "waiting-for-checks" || (status.kind === "cloud" && status.line.since_ms !== null));
  /**
   * A press on the closed dock also reaches the dock, which opens first, so this row must ignore
   * that click.
   */
  let openAtPress = false;
  function closeOrOpen(event: MouseEvent): void {
    if (!opened) { onToggle(); return; }
    if (!openAtPress || (event.target instanceof Element && event.target.closest("button, a, input, select, label"))) return;
    onToggle();
  }
  // Focus draws its own working clock in the open conversation. Team and Full do not.
  let saidAbove = $derived(opened && lens === "focus" && status.kind === "working");
  let words = $derived(status.kind === "waiting" ? waitingWords(status.waitingFor) : status.kind === "cloud" ? status.line.words : LABELS[status.kind]);
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="c2-rest" class:c2-rest--opened={opened} data-conversation-rest-bar data-conversation-rest-state={status.kind}
  data-conversation-rest-ask-below={askBelow || undefined} onpointerdown={() => { openAtPress = opened; }} onclick={closeOrOpen}>
  <div class="c2-rest-row">
    <span class="c2-rest-status">
      {#if !saidAbove}
        <SystemLine mark={live ? "spinner" : "dot"} data-conversation-rest-line="">{words}{#if status.clock !== null}{" for "}<span data-conversation-rest-clock>{status.clock}</span>{/if}</SystemLine>
      {/if}
    </span>
    {#if opened}
      {#if notices}<span class="c2-rest-notices">{@render notices()}</span>{/if}
      <span class="c2-rest-lens"><ConversationLensSwitch bind:lens /></span>
    {/if}
    <button type="button" class="c2-rest-control" data-conversation-state-control
      data-conversation-expand={!opened || undefined} data-conversation-collapse={opened || undefined}
      aria-label={opened ? "Close the conversation" : "Open the conversation full height"}
      {...shortcutAttributes("conversation", opened ? "Close" : "Open")}
      onclick={(event) => { event.stopPropagation(); onToggle(); }}>
      <span class="c2-rest-control-label">{opened ? "Close" : "Open"}<KeyMark glyph={opened ? "esc" : "↩"} /></span>
      <svg class="c2-rest-control-arrow" viewBox="0 0 16 16" aria-hidden="true" data-conversation-open-arrow><path d="m4 10 4-4 4 4" /></svg>
    </button>
  </div>
  {#if !opened && (status.kind === "working" || status.kind === "waiting-for-checks") && status.failure}
    <SystemLine mark="failure" role="alert">{status.failure}</SystemLine>
  {/if}
  {#if !opened && !askBelow && preview}<span class="c2-rest-preview" data-conversation-unread-preview>{preview}</span>{/if}
</div>

<style>
  .c2-rest { position:relative; display:flex; flex:none; flex-direction:column; align-items:stretch; gap:var(--cv-s1);
    width:100%; min-width:0; padding:0 0 var(--cv-s1); color:var(--cv-system-ink); cursor:pointer;
    font:var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font); font-variant-numeric:tabular-nums; }
  /* A short canvas gradient carries the page into the dock, so a line scrolling under it is
     covered within a few pixels instead of cut (the dock has no surface). */
  .c2-rest:not(.c2-rest--opened)::before { content:""; position:absolute; left:0; right:0; bottom:100%; height:var(--cv-s5);
    background:linear-gradient(to bottom, transparent, var(--cv-canvas)); pointer-events:none; }
  .c2-rest-row { display:flex; align-items:center; gap:var(--cv-s2); min-width:0; min-height:40px; }
  .c2-rest-status { flex:1 1 auto; min-width:0; display:flex; }
  .c2-rest-notices { flex:none; display:inline-flex; align-items:center; gap:var(--cv-s2); }
  .c2-rest-lens { flex:none; display:flex; align-items:center; gap:var(--cv-s2); animation:c2-rest-arrive var(--cv-dur-fast) var(--cv-ease-out); }
  @keyframes c2-rest-arrive { from { opacity:0; transform:translateX(8px); } }
  .c2-rest:has(> .c2-rest-preview) { gap:0; }
  .c2-rest:has(> .c2-rest-preview) .c2-rest-row { min-height:36px; }
  /* Open and Close are a quiet text control: no fill and no edge at rest, pink on hover.
     Its label keeps one width, so the control does not move when it changes. */
  .c2-rest-control { flex:none; display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 12px 0 14px;
    border:0; border-radius:999px; background:transparent; color:var(--cv-system-action-ink); cursor:pointer;
    font:var(--cv-weight-label) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    transition:color var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out); }
  .c2-rest-control-label { min-width:36px; }
  .c2-rest-control-arrow { flex:none; width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round;
    transition:transform var(--cv-dur-fast) var(--cv-ease-out); }
  .c2-rest--opened .c2-rest-control-arrow { transform:rotate(180deg); }
  .c2-rest:not(.c2-rest--opened):hover .c2-rest-control, .c2-rest--opened:hover:not(:has(.c2-rest-lens:hover)) .c2-rest-control,
  :global([data-conversation-dock-hover]:not([data-conversation-dock-state="opened"])) .c2-rest-control, .c2-rest-control:hover, .c2-rest-control:focus-visible {
    color:var(--control-lit-ink); background-color:var(--control-open-fill-hover); }
  .c2-rest-control:focus-visible { outline:var(--cv-focus-width) solid var(--cv-accent); outline-offset:var(--cv-focus-offset); }
  .c2-rest-preview { max-width:var(--page-prose-measure); display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; line-clamp:3; overflow:hidden;
    white-space:normal; color:var(--cv-t2); font:var(--cv-weight-body) var(--cv-type-ui)/var(--cv-leading-ui) var(--cv-font); }
  @media (prefers-reduced-motion: reduce) { .c2-rest-lens { animation:none; } .c2-rest-control-arrow { transition:none; } }
</style>
