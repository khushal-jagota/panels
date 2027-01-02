<script lang="ts">
  import { isAppProtocol } from "../../../server/shared/appAddress";
  import { onDestroy, tick, untrack } from "svelte";
  import { get } from "svelte/store";
  import { connectionStatus, probeServer, type ConnectionStatus } from "../lib/liveSocket";
  import { desktopBridge } from "../desktop/bridge";
  import { refreshScreen } from "../lib/resourceVersions/refresh";
  import { isStep, pictureUrl, type SidebarCard } from "../lib/sidebarCards";
  import { POINT_CARD } from "../lib/capture/offer";
  import { requestReleaseReload } from "../lib/releaseMonitor";
  import { retryChangeStream } from "../lib/changeStream";
  import { isMoving, move, release } from "../lib/motion/engine";
  import { closeDialog, openDialog, POP_AWAY } from "../lib/motion/presence";
  import { TIMINGS, timingProgress } from "../lib/motion/timings";
  import { homeMove } from "../lib/updates/movedFolder.svelte";
  import type { UpdateActionError } from "../lib/updates/logic/actionError";

  let { connectionState, request, attempt, actionError, ondismiss, oninstall, onretry }: {
    connectionState: ConnectionStatus;
    request: SidebarCard | null;
    attempt?: string;
    actionError: UpdateActionError | null;
    ondismiss: (card: SidebarCard) => void;
    oninstall: () => void; onretry: (action: "retry" | "retry_machines") => void;
  } = $props();
  const desktop = typeof location !== "undefined" && isAppProtocol(location.protocol) && location.host === "app";
  let reachDialog = $state<HTMLDialogElement | null>(null);
  let serverAddress = $state("");
  let checking = $state(false);
  let reachFailed = $state(false);
  /** A home on Tailscale. The name of its Mac is part of the address. */
  const onTailscale = typeof location !== "undefined" && location.hostname.endsWith(".ts.net");
  const reachTitle = $props.id();
  const stopped = $derived(homeMove.now?.state === "stopped" ? homeMove.now : null);
  /** A home needs about half a minute for the rest of its move. */
  const MOVE_PROBES = 30, MOVE_PROBE_MILLISECONDS = 2_000;

  async function openReachDialog(): Promise<void> {
    reachFailed = false;
    serverAddress = await desktopBridge().storedServerAddress() ?? "";
    if (reachDialog) openDialog(reachDialog, { away: POP_AWAY });
  }
  function closeReachDialog(): void {
    if (reachDialog) void closeDialog(reachDialog, { away: POP_AWAY });
  }

  async function retryServer(): Promise<void> {
    checking = true;
    reachFailed = false;
    try {
      if (stopped) await desktopBridge().continueHomeMove().catch(() => {});
      let answers = await probeServer();
      for (let probe = 0; stopped && !answers && probe < MOVE_PROBES; probe++) {
        await new Promise(done => setTimeout(done, MOVE_PROBE_MILLISECONDS));
        answers = await probeServer();
      }
      if (!answers && get(connectionStatus) !== "connected") {
        reachFailed = true;
        return;
      }
      retryChangeStream();
      void refreshScreen();
      closeReachDialog();
    } finally { checking = false; }
  }

  $effect(() => {
    if (connectionState === "connected") { reachFailed = false; closeReachDialog(); }
  });

  let displayed = $state.raw<SidebarCard | null>(null);
  let textOut = $state(false);
  async function reconnect() {
    checking = true;
    reachFailed = false;
    try {
      retryChangeStream();
      reachFailed = !await probeServer() && get(connectionStatus) !== "connected";
    } finally { checking = false; }
  }
  function press(card: SidebarCard) {
    switch (card.statusAction) {
      case "install": return oninstall;
      case "refresh": return desktop ? undefined : requestReleaseReload;
      case "reconnect": return desktop && card.id === "unreachable" ? openReachDialog : reconnect;
      case "retry": return () => onretry("retry");
      case "retry_machines": return () => onretry("retry_machines");
      default: return card.press;
    }
  }
  let open = $state(false);
  let closing = $state(false);
  let slot = $state<HTMLDivElement | null>(null);

  // A row from 0fr to 1fr cannot carry a swap between two open occupants, and cannot take a
  // different starting size part way through one.
  function animateHeight(from: number, to: number, delay = 0): void {
    if (!slot) return;
    if (Math.abs(to - from) <= 0.5) { dropResize(); return; }
    move(slot, { height: to }, "move", { from: { height: from }, delay });
  }

  // Target the card's own height, not the slot's: the slot's row can still be entering or
  // reopening, which makes the height snap.
  function cardHeight(): number | null {
    const card = slot?.querySelector<HTMLElement>(".status-card");
    if (!card) return null;
    return card.getBoundingClientRect().height
      + (parseFloat(window.getComputedStyle(card).marginBottom) || 0);
  }

  function takeHeight(previous: number): void {
    const target = cardHeight();
    if (target === null) { dropResize(); return; }
    animateHeight(previous, target);
  }

  // Collapse from the size on screen: cancelling the swap first puts the slot back at its taller
  // intrinsic height, which reads as a jump.
  function collapseHeight(): void {
    if (!slot || !isMoving(slot)) { dropResize(); return; }
    animateHeight(slot.getBoundingClientRect().height, 0, TIMINGS.state.duration * 1000);
  }

  function dropResize(): void {
    if (slot) release(slot);
  }

  // The slot leaves with the component. A detached node keeps a running effect alive.
  onDestroy(dropResize);

  $effect(() => {
    const next = request;
    let obsolete = false;
    let frame: number | undefined;
    let timer: number | undefined;
    if (next) {
      const replacing = untrack(() => open && displayed && displayed.id !== next.id);
      const previousHeight = replacing && slot ? slot.getBoundingClientRect().height : null;
      const returningHeight = untrack(() =>
        !replacing && !open && slot && isMoving(slot) ? slot.getBoundingClientRect().height : null);
      const applyWord = async () => {
        if (obsolete) return;
        // The row can still move during the text fade. Start from its current
        // rendered height, rather than the height from before that fade.
        const handoverHeight = previousHeight !== null && slot ? slot.getBoundingClientRect().height : null;
        displayed = next;
        textOut = false;
        closing = false;
        await tick();
        if (!obsolete && handoverHeight !== null) takeHeight(handoverHeight);
      };
      if (replacing && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        textOut = true;
        timer = window.setTimeout(() => { void applyWord(); },
          parseFloat(getComputedStyle(slot!).getPropertyValue("--motion-fast")) || 90);
      } else { void applyWord(); }
      // Establish collapsed layout before entrance. Updates retain the card,
      // including a reversal during exit.
      void tick().then(() => {
        if (obsolete) return;
        if (previousHeight !== null) return;
        if (slot) void slot.offsetHeight;
        frame = window.requestAnimationFrame(() => {
          if (obsolete) return;
          open = true;
          if (returningHeight === null) { dropResize(); return; }
          // Take the height only once the row is open, so the restored card is measurable.
          void tick().then(() => { if (!obsolete) takeHeight(returningHeight); });
        });
      });
    } else {
      collapseHeight();
      open = false;
      closing = true;
      timer = window.setTimeout(() => {
        displayed = null;
        closing = false;
      }, timingProgress("state").duration + timingProgress("move").duration);
    }
    return () => {
      obsolete = true;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  });
</script>

<div bind:this={slot} class="status-slot" data-shell-status data-update-attempt={attempt}
  data-open={open ? "" : undefined} data-closing={closing ? "" : undefined}
  aria-hidden={!request ? "true" : undefined}>
  <div role="status" aria-live="polite" inert={closing || textOut}>
    {#if displayed}
      {@const card = displayed}
      {@const action = press(card)}
      {@const phase = checking && card.statusAction === "reconnect" ? "running" : card.phase ?? "rest"}
      {@const done = phase === "done"}
      {@const copy = (done || phase === "sending") && card.done ? card.done : card}
      {@const slim = card.size === "slim"}
      {@const picture = copy.picture || card.picture}
      {#snippet pill()}
        {#if phase === "running"}
          <span class="card-action"><span class="spin"></span>{card.running}</span>
        {:else if done && card.done?.action}
          <span class="card-action">{card.done.action}</span>
        {:else if done && !slim}
          <span class="card-action"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Done</span>
        {:else if !done && phase !== "sending" && action}
          <span class="card-action">{card.action}<svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={card.statusAction === "reconnect" && !stopped
              ? "M19.25 12A7.25 7.25 0 0 1 6.6 16.85M4.75 12A7.25 7.25 0 0 1 17.4 7.15M17.75 3.75v3.6h-3.6M6.25 20.25v-3.6h3.6"
              : "M5 12h13M13 6.5l5.5 5.5-5.5 5.5"}/>
          </svg></span>
        {/if}
      {/snippet}
      <div class="status-card" data-size={card.size} data-phase={phase} data-picture={picture}
        data-kind={card.kind} data-status-state={card.id} data-navigation-health={card.health}
        data-connection-status={card.health ? undefined : ""} data-connection-state={connectionState}>
        <button type="button" class="card-button" disabled={!action || !(phase === "rest" || (done && card.done?.action))}
          aria-label={copy.title} data-status-action={card.statusAction} data-point-preview={card.id === POINT_CARD ? "" : undefined} onclick={action}>
          {#if card.picture || card.pictureAddress}
            {#key card.picture}
              <span class={slim ? "tile" : "scene"} style:background-image={`url(${card.pictureAddress ?? pictureUrl(card.picture!)})`}></span>
            {/key}
          {/if}
          {#if card.done?.picture}
            {#key card.done.picture}
              <span class="scene scene-done" style:background-image={`url(${pictureUrl(card.done.picture)})`}></span>
            {/key}
          {/if}
          <span class="swap" data-out={textOut ? "" : undefined}>
            <span class="title">{copy.title}</span>
            {#if copy.line && (!slim || done)}<span class="line">{copy.line}</span>{/if}
            {#if slim}{@render pill()}{/if}
          </span>
          {#if !slim}{@render pill()}{/if}
          {#if phase === "running" && card.kind === "version"}<span class="track"></span>{/if}
        </button>
        {#if card.close || (isStep(card) && !done && !(card.kind === "offer" && phase === "running"))}
          <button type="button" class="dismiss" aria-label={`Dismiss ${copy.title}`} onclick={card.close ?? (() => ondismiss(card))}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        {/if}
      </div>
      {#if !desktop && onTailscale && reachFailed && card.id === "unreachable"}<span class="status-error" role="alert">Still no answer. If the Mac that runs Regular Staff has a new name, open the app on that Mac first. Then open the new address here. The app shows it under Change server address.</span>{/if}
      {#if actionError?.card === card.id}<span class="status-error" role="alert">{actionError.text}</span>{/if}
    {/if}
  </div>
</div>

{#if desktop}
  <dialog bind:this={reachDialog} aria-labelledby={reachTitle} data-desktop-connection-dialog
    oncancel={(event) => { event.preventDefault(); closeReachDialog(); }}
    onclick={(event) => { if (event.target === reachDialog) closeReachDialog(); }}>
    <div class="reach-dialog">
      {#if stopped}
        <h2 id={reachTitle}>Regular Staff is off on this computer</h2>
        <p>Its move to the new folder did not finish. All your work is still here. Press Try again. If it stays off, restart this computer.</p>
        <p>This file says why: {stopped.report}</p>
        <button type="button" class="button button--secondary show-file" onclick={() => void desktopBridge().showHomeMoveReport()}>Show the file</button>
      {:else}
        <h2 id={reachTitle}>Can't reach the server</h2>
        <p>{serverAddress}</p>
      {/if}
      {#if reachFailed}<p class="reach-problem" role="alert">Still no answer.</p>{/if}
      {#if !stopped && serverAddress.endsWith(".ts.net") && connectionState !== "offline"}<p>The computer that runs Regular Staff can be off, or it can have a new name in Tailscale. Open the app on that computer first. Then choose Change server here.</p>{/if}
      <footer>
        <a class="button button--ghost" href={`${location.protocol}//setup/`}>Change server…</a>
        <button type="button" class="button button--primary" onclick={retryServer} disabled={checking}>
          {#if checking}<span class="reach-spinner" aria-hidden="true"></span>{/if}{checking ? "Checking…" : "Try again"}
        </button>
      </footer>
    </div>
  </dialog>
{/if}

<style>
  dialog { width: min(var(--desktop-dialog-width), calc(100% - var(--space-5))); margin: auto; padding: 0; border: var(--border-hairline) solid var(--border-color); border-radius: var(--radius-lg); background: var(--surface-2); color: var(--text-default); box-shadow: var(--shadow-float); }
  dialog::backdrop { background: var(--scrim); }
  .reach-dialog { padding: var(--space-5); display: flex; flex-direction: column; gap: var(--space-3); }
  .reach-dialog h2 { font-size: var(--type-row); font-weight: var(--weight-title); color: var(--text-strong); margin: 0; }
  .reach-dialog p { font-size: var(--type-body); color: var(--text-muted); overflow-wrap: anywhere; margin: 0; }
  .reach-dialog .show-file { align-self: start; }
  .reach-dialog .reach-problem { color: var(--accent-error); }
  .reach-dialog footer { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
  .reach-spinner { width: var(--button-icon); height: var(--button-icon); border: var(--border-hairline) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (prefers-reduced-motion: reduce) { .reach-spinner { animation: none; } }

  .status-slot { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--timing-move-duration) var(--timing-ease); }
  .status-slot > div { min-height: 0; overflow: hidden; }
  .status-slot[data-open] { grid-template-rows: 1fr; }
  .status-slot[data-closing] { grid-template-rows: 0fr; transition-delay: var(--timing-state-duration); }
  .status-card {
    container-type: inline-size;
    --wall: var(--sidebar-card-day-wall); --ink: var(--sidebar-card-day-ink); --soft-ink: var(--sidebar-card-day-soft-ink);
    --action: var(--sidebar-card-day-ink); --action-ink: var(--sidebar-card-light-ink); --tick: var(--sidebar-card-day-tick);
    position: relative; margin-bottom: var(--stage-gap);
    opacity: 0; transform: translateY(var(--space-1));
    transition: opacity var(--timing-move-duration) var(--timing-ease) var(--timing-make-room), transform var(--timing-move-duration) var(--timing-ease) var(--timing-make-room), background-color var(--timing-move-duration) var(--timing-ease);
  }
  .status-slot[data-open] .status-card { opacity: 1; transform: none; }
  .status-slot[data-closing] .status-card {
    opacity: 0; transform: translateY(calc(var(--space-1) * -1));
    transition: opacity var(--timing-state-duration) var(--timing-ease), transform var(--timing-state-duration) var(--timing-ease);
  }
  .swap { transition: opacity var(--motion-fast) var(--motion-ease); }
  .swap[data-out] { opacity: 0; }
  .status-error { display: block; margin: calc(var(--space-1) * -1) var(--space-1) var(--stage-gap); color: var(--accent-error); font-size: var(--type-small); white-space: normal; }
  /* The felt room: words on its empty wall, by day or, for a problem, by night. The scene has its
     own light, so its colours are the same in both themes. */
  :is([data-picture="cant-reach"], [data-picture="connection-stopped"], [data-picture="connections-stopped"]) { --wall: var(--sidebar-card-night-wall); --ink: var(--sidebar-card-light-ink); --soft-ink: var(--sidebar-card-night-soft-ink); }
  [data-kind="problem"]:not([data-phase="done"]) { --action: var(--final-square-5); --action-ink: var(--sidebar-card-problem-action-ink); }
  [data-size="slim"] { --ink: var(--tone-strong); }
  /* The app's one focus ring reads these. The slot clips anything outside the card, so the ring
     stands inside it, in the card's own ink. */
  .status-card button { --focus-ring: var(--ink); --focus-offset: -3px; }
  .card-button {
    --copy-width: 152px;
    position: relative; isolation: isolate; display: flex; flex-direction: column; align-items: flex-start;
    width: 100%; height: 150px; padding: 14px 14px 14px 16px; border: 0; border-radius: var(--sidebar-card-radius);
    overflow: hidden; text-align: left; font: inherit; color: var(--ink); opacity: 1; background: var(--wall);
    transition: background-color var(--timing-move-duration) var(--timing-ease), color var(--timing-move-duration) var(--timing-ease);
  }
  .card-button:disabled { cursor: default; -webkit-text-fill-color: currentColor; }
  button:enabled { cursor: pointer; }
  .swap { position: relative; width: var(--copy-width); }
  .title { text-wrap: balance; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: 18px; font-weight: 600; line-height: 1.08; letter-spacing: -.035em; overflow-wrap: anywhere;
    /* The tight lines clip a descender without this. */
    padding-bottom: 3px; margin-bottom: -3px; }
  .line { display: block; margin-top: 6px; text-wrap: balance; font-size: 12px; line-height: 1.35; color: var(--soft-ink); }
  [data-status-state^="story-"] .line { max-width: 120px; }
  /* The names of agents and computers can be long. */
  [data-status-state="agent-programs"] .line { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .card-action {
    position: relative; margin-top: auto; height: 28px; padding: 0 13px; border-radius: var(--radius-pill);
    background: var(--action); color: var(--action-ink); font-size: 13px; font-weight: 500; display: flex;
    align-items: center; gap: 6px; white-space: nowrap;
    transition: transform var(--timing-state-duration) var(--timing-ease);
  }
  svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  /* Behind the button's own focus ring, which it would cover. */
  .scene {
    position: absolute; z-index: -1; inset: 0 0 0 auto; width: 100%; background-position: right 80%; background-size: cover; transform-origin: 85% 60%;
    transition: transform var(--timing-move-duration) var(--timing-ease), opacity var(--timing-move-duration) var(--timing-ease);
  }
  [data-open] .scene { animation: rise var(--timing-move-duration) var(--timing-ease) var(--timing-make-room) backwards; }
  @keyframes rise { from { transform: translateX(18px) scale(1.04); opacity: 0; } }
  .scene-done { opacity: 0; }
  :is([data-phase="done"], [data-phase="sending"]) .scene-done { opacity: 1; }
  :is([data-phase="done"], [data-phase="sending"]) .scene:has(+ .scene-done) { opacity: 0; }
  /* The computer stands far left in this scene. It moves right, and the wall fades in beside it. */
  [data-picture="update"] .scene { right: -44px; mask-image: linear-gradient(90deg, transparent, black 35%); }
  /* The approved card shows more of the desk than the others. */
  [data-picture="self-improving"] .scene { background-position: right 70%; }
  [data-phase="done"] .card-action svg { color: var(--tick); }
  [data-size="large"] .card-button { height: 196px; }
  [data-size="large"] .title { -webkit-line-clamp: 4; line-clamp: 4; font-size: 21px; line-height: 1.05; }
  [data-size="large"] .line { font-size: 13px; }
  [data-phase="running"] .card-action {
    max-width: var(--copy-width); white-space: normal; text-wrap: balance; line-height: 15px;
  }
  .card-button:disabled .card-action { background: none; padding: 0; --action-ink: var(--ink); }
  .spin { flex: none; width: 13px; height: 13px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .track { position: absolute; inset: auto 0 0; height: 3px; background: rgb(255 255 255 / 18%); }
  .track::before { content: ""; display: block; height: 100%; width: 40%; background: var(--ink); animation: progress var(--motion-loop-bounce) var(--timing-ease) infinite alternate; }
  @keyframes progress { to { transform: translateX(150%); } }
  .dismiss { position: absolute; top: 8px; right: 8px; width: 22px; height: 22px; border-radius: 50%; border: 0; padding: 0; display: grid; place-items: center; background: color-mix(in srgb, var(--sidebar-card-light-ink) 85%, transparent); color: var(--sidebar-card-day-ink); }
  .dismiss svg { width: 12px; height: 12px; stroke-width: 2.4; }
  [data-size="slim"] .card-button { --copy-width: 100%; height: 72px; padding: 8px 36px 8px 8px; flex-direction: row; align-items: center; gap: 12px; background: var(--surface-rail); }
  [data-kind="notice"] .card-button { padding-inline: 14px; color: var(--tone-secondary); }
  [data-size="slim"] .dismiss { background: rgb(var(--lift-rgb) / 9%); color: var(--tone-secondary); }
  .tile { flex: none; width: 56px; height: 56px; border-radius: 10px; background-size: cover; background-position: center; transition: transform var(--timing-move-duration) var(--timing-ease); }
  [data-size="slim"] .swap { width: auto; min-width: 0; flex: 1; }
  [data-size="slim"] .title { font-size: 15px; line-height: 19px; letter-spacing: -.015em; }
  [data-size="slim"] .card-action { margin-top: 4px; height: auto; padding: 0; background: none; font-size: 12.5px; color: var(--tone-secondary); }
  [data-size="slim"] .line { margin-top: 2px; font-size: 12px; color: var(--tone-secondary); opacity: 1; }
  [data-phase="done"] .tile { opacity: .4; }
  /* The scene is drawn for the sidebar's own width. A wider card keeps it that size, at the right. */
  @container (min-width: 321px) {
    .scene { width: 320px; mask-image: linear-gradient(90deg, transparent, black 35%); }
  }
  @container (max-width: 260px) {
    .card-button { --copy-width: 132px; }
    .scene { right: -28px; mask-image: linear-gradient(90deg, transparent, black 35%); }
    /* The bow is at the right edge of these two. */
    :is([data-picture="wrap"], [data-picture="wrapped"]) .scene { right: 0; }
    [data-size="large"] .title { font-size: 18px; line-height: 1.08; }
    [data-size="large"] .line { font-size: 12px; }
    [data-size="slim"] .card-button { gap: 6px; padding-right: 28px; }
    [data-size="slim"] .title { font-size: 13px; line-height: 15px; }
    [data-size="slim"] .card-action { white-space: normal; font-size: 12px; line-height: 13px; }
    [data-phase="done"] .card-button { padding-right: 8px; }
    [data-size="slim"] .line { line-height: 13px; }
  }
  /* The sidebar of a small phone with the largest text. The words need the room of the picture. */
  @container (max-width: 180px) {
    .tile { display: none; }
    [data-size="slim"] .card-button { padding-left: 14px; }
    [data-size="medium"] .line { display: none; }
  }
  @media (hover: hover) {
    .card-button:enabled:hover .card-action { transform: translateX(3px); }
    .card-button:enabled:hover .scene { transform: scale(1.05); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { [data-size="slim"] .card-button:enabled:hover { background: color-mix(in srgb, var(--surface-rail), rgb(var(--lift-rgb)) 7%); } }
    .card-button:enabled:hover .tile { transform: scale(1.06) rotate(-3deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .status-slot, .status-slot * { transition: none !important; animation: none !important; }
    .track::before { animation: none; }
  }
</style>
