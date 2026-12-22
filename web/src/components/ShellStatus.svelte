<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { get } from "svelte/store";
  import { connectionStatus, probeServer, type ConnectionStatus } from "../lib/liveSocket";
  import { desktopBridge } from "../desktop/bridge";
  import { refreshScreen } from "../lib/resourceVersions/refresh";
  import { isStep, type SidebarCard } from "../lib/sidebarCards";
  import { requestReleaseReload } from "../lib/releaseMonitor";
  import { retryChangeStream } from "../lib/changeStream";
  import { isMoving, move, release } from "../lib/motion/engine";
  import { closeDialog, openDialog, POP_AWAY } from "../lib/motion/presence";
  import { TIMINGS, timingProgress } from "../lib/motion/timings";

  let { connectionState, request, attempt, actionError, ondismiss, oninstall, onretry }: {
    connectionState: ConnectionStatus;
    request: SidebarCard | null;
    attempt?: string;
    actionError: string | null;
    ondismiss: (card: SidebarCard) => void;
    oninstall: () => void; onretry: (action: "retry" | "retry_machines") => void;
  } = $props();
  const desktop = typeof location !== "undefined" && location.protocol === "panels:" && location.host === "app";
  let reachDialog = $state<HTMLDialogElement | null>(null);
  let serverAddress = $state("");
  let checking = $state(false);
  let reachFailed = $state(false);
  const reachTitle = $props.id();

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
      if (!await probeServer() && get(connectionStatus) !== "connected") {
        reachFailed = true;
        return;
      }
      retryChangeStream();
      void refreshScreen();
      closeReachDialog();
    } finally { checking = false; }
  }

  $effect(() => {
    if (connectionState === "connected") closeReachDialog();
  });

  let displayed = $state.raw<SidebarCard | null>(null);
  let textOut = $state(false);
  async function reconnect() {
    checking = true;
    try {
      retryChangeStream();
      await probeServer();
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

  // The slot's height has one lifecycle and one rule: every handover starts from the
  // size on screen. The 0fr to 1fr row carries an entrance and an exit on its own, but
  // it cannot carry a swap between two open occupants, and it cannot be handed a
  // different starting size part way through one. So three moments take the height
  // here — a swap, a collapse, and a return during that collapse — and each reads the
  // rendered size first. Opposite directions share the rule, so neither can expose a
  // size the user was not already looking at.
  //
  // A new handover starts from the size on screen.
  function animateHeight(from: number, to: number, delay = 0): void {
    if (!slot) return;
    if (Math.abs(to - from) <= 0.5) { dropResize(); return; }
    move(slot, { height: to }, "move", { from: { height: from }, delay });
  }

  // The endpoint is always the card's own height. The slot is not a reliable endpoint:
  // its row can still be entering or reopening, so measuring it targets an intermediate
  // size, and the height snaps to the full card when the effect ends. The card does not
  // move with the row, because the row clips it rather than sizing it.
  function cardHeight(): number | null {
    const card = slot?.querySelector<HTMLElement>(".status-card");
    if (!card) return null;
    return card.getBoundingClientRect().height
      + (parseFloat(window.getComputedStyle(card).marginBottom) || 0);
  }

  // One contract for a handoff that keeps the card: leave from the size on screen, land
  // on the card's own height. A swap and a return during the collapse both use it.
  function takeHeight(previous: number): void {
    const target = cardHeight();
    if (target === null) { dropResize(); return; }
    animateHeight(previous, target);
  }

  // The collapse leaves from the size on screen. Cancelling the swap first would put
  // the slot back at the taller intrinsic height for the row transition to start from,
  // which reads as a jump up before the fall. The row still collapses underneath on the
  // same schedule, so both land on zero together.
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
      // A swap between two open occupants owns its own distance. An entrance does not:
      // the row glide already carries it.
      const replacing = untrack(() => open && displayed && displayed.id !== next.id);
      const previousHeight = replacing && slot ? slot.getBoundingClientRect().height : null;
      // A return during the collapse keeps the size the collapse had reached.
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
      {#snippet pill()}
        {#if phase === "running"}
          <span class="poster-pill"><span class="spin"></span>{card.running}</span>
        {:else if done && card.done?.action}
          <span class="poster-pill">{card.done.action}</span>
        {:else if phase === "sending"}
        {:else if done && !slim}
          <span class="poster-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Done</span>
        {:else if !done && action}
          <span class="poster-pill">{card.action}<svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={card.statusAction === "reconnect" ? "M20 11a8 8 0 1 0-2 6M20 5v6h-6" : "M4 12h16m-7-7 7 7-7 7"}/>
          </svg></span>
        {/if}
      {/snippet}
      <div class="status-card" data-size={card.size} data-phase={phase} data-picture={card.picture}
        data-kind={card.kind} data-status-state={card.id} data-navigation-health={card.health}
        data-connection-status={card.health ? undefined : ""} data-connection-state={connectionState}>
        <button type="button" class="poster" disabled={!action || !(phase === "rest" || (done && card.done?.action))}
          aria-label={copy.title} data-status-action={card.statusAction} onclick={action}>
          {#if card.picture}
            {#key card.picture}
              <span class={slim ? "tile" : "pic"} style:background-image={`url(/assets/poster/${card.picture}.webp)`}></span>
            {/key}
          {/if}
          {#if !slim && phase !== "sending" && !card.done?.action}
            <svg class="big" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
          {/if}
          <span class="swap" data-out={textOut ? "" : undefined}>
            <span class="title">{copy.title}</span>
            {#if copy.line && (!slim || done)}<span class="line">{copy.line}</span>{/if}
            {#if slim}{@render pill()}{/if}
          </span>
          {#if !slim}{@render pill()}{/if}
          {#if phase === "running" && card.kind === "version"}<span class="track"></span>{/if}
        </button>
        {#if isStep(card) && !done}
          <button type="button" class="dismiss" aria-label={`Dismiss ${card.title}`} onclick={() => ondismiss(card)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        {/if}
      </div>
      {#if actionError && card.statusAction}<span class="status-error" role="alert">{actionError}</span>{/if}
    {/if}
  </div>
</div>

{#if desktop}
  <dialog bind:this={reachDialog} aria-labelledby={reachTitle} data-desktop-connection-dialog
    oncancel={(event) => { event.preventDefault(); closeReachDialog(); }}
    onclick={(event) => { if (event.target === reachDialog) closeReachDialog(); }}>
    <div class="reach-dialog">
      <h2 id={reachTitle}>Can't reach the server</h2>
      <p>{serverAddress}</p>
      {#if reachFailed}<p class="reach-problem" role="alert">Still no answer.</p>{/if}
      <footer>
        <a class="button button--ghost" href="panels://setup/">Change server…</a>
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
  .reach-dialog .reach-problem { color: var(--accent-error); }
  .reach-dialog footer { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
  .reach-spinner { width: var(--button-icon); height: var(--button-icon); border: var(--border-hairline) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: panels-spin var(--motion-loop-spin) linear infinite; }
  @media (prefers-reduced-motion: reduce) { .reach-spinner { animation: none; } }

  /* The slot opens on the move timing. The card arrives on the move timing once the slot has
     begun to open, and leaves on the state timing. */
  .status-slot { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--timing-move-duration) var(--timing-ease); }
  .status-slot > div { min-height: 0; overflow: hidden; }
  .status-slot[data-open] { grid-template-rows: 1fr; }
  .status-slot[data-closing] { grid-template-rows: 0fr; transition-delay: var(--timing-state-duration); }
  .status-card {
    container-type: inline-size; --color: var(--place-tile-review); --ink: var(--place-tile-review-glyph);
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
  [data-picture="iphone"] { --color: var(--final-square-1); --ink: var(--poster-phone-ink); }
  [data-picture="computer"] { --color: var(--place-tile-usage); --ink: var(--poster-computer-ink); }
  [data-kind="problem"] { --color: var(--final-square-5); --ink: var(--poster-problem-ink); }
  .poster {
    --copy-width: 146px;
    position: relative; display: flex; flex-direction: column; align-items: flex-start;
    width: 100%; height: 150px; padding: 16px; border: 0; border-radius: var(--poster-radius);
    overflow: hidden; text-align: left; font: inherit; color: var(--poster-ink); opacity: 1;
    background: color-mix(in oklab, var(--color) 22%, var(--poster-base));
    transition: background-color var(--timing-state-duration) var(--timing-ease);
  }
  .poster:disabled { cursor: default; -webkit-text-fill-color: currentColor; }
  button:enabled { cursor: pointer; }
  button:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: -3px; }
  .swap { position: relative; width: var(--copy-width); }
  .title { text-wrap: balance; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: 18px; font-weight: 650; line-height: 22px; letter-spacing: -.01em; overflow-wrap: anywhere; }
  .line { display: block; text-wrap: balance; margin-top: 5px; font-size: 12.5px; line-height: 17px; opacity: .62;
    transition: opacity var(--timing-state-duration) var(--timing-ease); }
  .poster-pill {
    position: relative; margin-top: auto; height: 30px; padding: 0 14px; border-radius: var(--radius-pill);
    background: rgb(255 255 255 / 12%); font-size: 13.5px; font-weight: 600; display: flex;
    align-items: center; gap: 6px; white-space: nowrap;
    transition: background-color var(--timing-state-duration) var(--timing-ease), color var(--timing-state-duration) var(--timing-ease), transform var(--timing-state-duration) var(--timing-ease);
  }
  svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  .pic {
    position: absolute; inset: 0 0 0 34px; mask-image: linear-gradient(90deg, transparent, black 45%);
    background-position: right 70%; background-size: cover; transform-origin: 90% 70%;
    transition: transform var(--timing-move-duration) var(--timing-ease), filter var(--timing-state-duration) var(--timing-ease), opacity var(--timing-move-duration) var(--timing-ease);
  }
  [data-open] .pic { animation: rise var(--timing-move-duration) var(--timing-ease) var(--timing-make-room) backwards; }
  @keyframes rise { from { transform: translateX(18px) scale(1.04); opacity: 0; } }
  .big { position: absolute; right: 18px; bottom: 16px; width: 92px; height: 92px; stroke-width: 2.6;
    color: var(--place-tile-settled-glyph); opacity: 0; transform: scale(.6) rotate(-12deg);
    transition: transform var(--timing-move-duration) var(--timing-ease), opacity var(--timing-state-duration) var(--timing-ease); }
  :is([data-phase="done"], [data-phase="sending"]) .pic { opacity: 0; }
  [data-phase="done"] .big { opacity: 1; transform: none; }
  :is([data-phase="done"], [data-phase="sending"]) .poster { background: color-mix(in oklab, var(--place-tile-settled) 70%, var(--poster-base)); }
  [data-kind="problem"] .poster-pill { background: var(--final-square-5); }
  [data-phase="done"] .poster:enabled .poster-pill { background: rgb(255 255 255 / 16%); }
  [data-size="large"] .poster { height: 196px; --copy-width: 180px; }
  [data-size="large"] .title { -webkit-line-clamp: 4; line-clamp: 4; font-size: 21px; line-height: 1.05; }
  [data-size="large"] .line { font-size: 13px; }
  [data-size="large"] .pic { right: -44px; left: max(34px, 100% - 266px); }
  [data-phase="running"] .poster-pill {
    max-width: var(--copy-width); white-space: normal; text-wrap: balance; line-height: 15px;
  }
  .poster:disabled .poster-pill { background: none; padding: 0; }
  .spin { flex: none; width: 13px; height: 13px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: panels-spin var(--motion-loop-spin) linear infinite; }
  .track { position: absolute; inset: auto 0 0; height: 3px; background: rgb(255 255 255 / 18%); }
  .track::before { content: ""; display: block; height: 100%; width: 40%; background: var(--ink); animation: progress var(--motion-loop-bounce) var(--timing-ease) infinite alternate; }
  @keyframes progress { to { transform: translateX(150%); } }
  .dismiss { position: absolute; top: 8px; right: 8px; width: 22px; height: 22px; border-radius: 50%; border: 0; padding: 0; display: grid; place-items: center; background: rgb(0 0 0 / 30%); color: var(--poster-ink); }
  .dismiss svg { width: 12px; height: 12px; stroke-width: 2.4; }
  [data-size="slim"] .poster { --copy-width: 100%; height: 72px; padding: 8px 36px 8px 8px; flex-direction: row; align-items: center; gap: 12px; background: var(--surface-rail); color: var(--tone-strong); }
  [data-kind="notice"] .poster { padding-inline: 14px; color: var(--tone-secondary); }
  [data-size="slim"] .dismiss { background: rgb(var(--lift-rgb) / 9%); color: var(--tone-secondary); }
  .tile { flex: none; width: 56px; height: 56px; border-radius: 10px; background-size: cover; background-position: center; transition: transform var(--timing-move-duration) var(--timing-ease); }
  [data-size="slim"] .swap { width: auto; min-width: 0; flex: 1; }
  [data-size="slim"] .title { font-size: 15px; line-height: 19px; letter-spacing: -.015em; }
  [data-size="slim"] .poster-pill { margin-top: 4px; height: auto; padding: 0; background: none; font-size: 12.5px; color: var(--tone-secondary); }
  [data-size="slim"] .line { margin-top: 2px; font-size: 12px; color: var(--tone-secondary); opacity: 1; }
  [data-phase="done"] .tile { opacity: .4; }
  @container (max-width: 260px) {
    .pic { mask-image: linear-gradient(90deg, transparent 20%, black 85%); }
    .big { width: 62px; height: 62px; right: 8px; }
    [data-size="slim"] .poster { gap: 6px; padding-right: 28px; }
    [data-size="slim"] .title { font-size: 13px; line-height: 15px; }
    [data-size="slim"] .poster-pill { white-space: normal; font-size: 12px; line-height: 13px; }
    [data-phase="done"] .poster { padding-right: 8px; }
    [data-size="slim"] .line { line-height: 13px; }
  }
  @media (hover: hover) {
    .poster:enabled:hover .line { opacity: .82; }
    .poster:enabled:hover .poster-pill { transform: translateX(3px); }
    [data-size="medium"] .poster:enabled:hover .poster-pill { background: var(--ink); color: var(--poster-hover); }
    .poster:enabled:hover .pic { transform: scale(1.05); filter: brightness(1.18) saturate(1.1); }
    [data-size="slim"] .poster:enabled:hover { background: color-mix(in srgb, var(--surface-rail), rgb(var(--lift-rgb)) 7%); }
    .poster:enabled:hover .tile { transform: scale(1.06) rotate(-3deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .status-slot, .status-slot * { transition: none !important; animation: none !important; }
    .track::before { animation: none; }
  }
</style>
