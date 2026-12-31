<script lang="ts">
  import { isAppProtocol } from "../../../../../server/shared/appAddress";
  import { captureKeys, changeCaptureKeys, keysText } from "../../../lib/capture/keys.svelte";
  import { canPoint } from "../../../lib/capture/window";
  import { isMacPlatform, keyCap } from "../../../lib/keyboard/shortcuts";
  import { wideLayout } from "../../../lib/stage/frame.svelte";
  import { contextMenu, pointerAnchor, type MenuPoint } from "../../../lib/contextMenu";
  import { floatingPanel } from "../../../lib/floatingPanel";
  import { moveMenuFocus } from "../../../lib/menuKeys";
  import { POP_AWAY } from "../../../lib/motion/presence";
  import { popoverIn, popoverOut } from "../../../lib/motion/popover";

  const MAC_APP = "https://github.com/regularstaff/regular-staff/releases/latest/download/Panels-mac-arm64.dmg";

  let { open = $bindable(false), root = $bindable(null), disabled, fileCount, onFile, onPoint, onCommand }: {
    open?: boolean;
    root?: HTMLDivElement | null;
    disabled: boolean;
    fileCount: number;
    onPoint?: () => void;
    onFile: () => void;
    onCommand?: () => void;
  } = $props();
  /** A phone has no window to point at. An older desktop app cannot take the picture. */
  const pointRow = $derived(onPoint !== undefined && wideLayout.current && (canPoint() || !isAppProtocol(location.protocol)));
  /** The note for a browser that cannot take the picture. */
  let explained = $state(false);
  let noteElement = $state<HTMLElement>();
  let point = $state<MenuPoint | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);

  /** Up and Down go from the + into the menu, and on through its rows. */
  function onkeydown(event: KeyboardEvent): void {
    if (open) moveMenuFocus(event, [...root?.querySelectorAll<HTMLElement>("[role='menuitem']:not(:disabled)") ?? []]);
  }
</script>

<svelte:window
  onpointerdowncapture={(event) => { if (explained && !noteElement?.contains(event.target as Node)) explained = false; }}
  onpaste={() => { explained = false; }}
  onkeydowncapture={(event) => { if (explained && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); explained = false; } }} />
<div class="chat-add" role="presentation" bind:this={root} {onkeydown}>
  <button
    type="button"
    class="chat-image chat-add-btn"
    bind:this={trigger}
    {@attach contextMenu(".chat-add", (at) => { if (!disabled) { point = at; open = true; } })}
    data-conversation-add
    aria-haspopup="menu"
    aria-expanded={open}
    aria-label={onCommand ? "Attach a file or add a command" : "Attach a file"}
    title={onCommand ? "Attach a file or add a command" : "Attach a file"}
    disabled={disabled}
    onclick={() => { point = null; open = !open; trigger?.focus({ preventScroll: true }); }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  </button>
  {#if open}
    <div class="chat-add-menu popover-panel" role="menu" popover="manual" {@attach floatingPanel(point ? pointerAnchor(point) : trigger, point ? "bottom-start" : "top-start")} in:popoverIn={{ phone: { from: POP_AWAY, timing: "state" } }} out:popoverOut={{ phone: POP_AWAY }}>
      <button
        type="button"
        class="chat-add-item"
        role="menuitem"
        disabled={disabled}
        data-conversation-file
        data-conversation-file-count={fileCount || undefined}
        onclick={() => { open = false; onFile(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 12.5l6.8-6.8a3 3 0 0 1 4.2 4.2l-8.2 8.2a5 5 0 0 1-7.1-7.1l8-8" />
        </svg>
        <span>File</span>
        {#if fileCount > 0}<span class="chat-add-count">{fileCount}</span>{/if}
      </button>

      {#if pointRow}
        <div class="chat-add-row" role="presentation">
        <button type="button" class="chat-add-item" role="menuitem" data-point-preview {disabled}
          onclick={() => { open = false; if (canPoint()) onPoint?.(); else explained = true; }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M9 12h6m-3-3v6" /></svg>
          <span>Point at something</span>
          {#if canPoint() && !captureKeys.taken}<span class="chat-add-count">{keyCap(keysText(captureKeys.keys))}</span>{/if}
        </button>
        {#if captureKeys.taken}
          <button type="button" class="chat-add-item chat-add-keys" role="menuitem" title={`Another app uses ${keysText(captureKeys.keys)}`} onclick={() => { open = false; changeCaptureKeys(); }}>Set keys</button>
        {/if}
        </div>
      {/if}
      {#if onCommand}
      <button
        type="button"
        class="chat-add-item"
        role="menuitem"
        disabled={disabled}
        data-conversation-slash
        onmousedown={(event) => event.preventDefault()}
        onclick={() => { open = false; onCommand(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5l-5 15" /></svg>
        <span>Write a command</span>
      </button>
      {/if}
    </div>
  {/if}
  {#if explained}
    <div bind:this={noteElement} class="point-note popover-panel" role="status" popover="manual" data-point-note {@attach floatingPanel(trigger, "top-start")} in:popoverIn out:popoverOut>
      <p>Pointing works in Chrome, Edge and the Mac app. {isMacPlatform() ? "Here, press ⌃⇧⌘4 and paste the picture." : "Take a screenshot and paste it here."}</p>
      {#if isMacPlatform()}<a class="button button--secondary" href={MAC_APP}>Get the Mac app</a>{/if}
    </div>
  {/if}
</div>

<style>
  .point-note { display: flex; align-items: center; gap: var(--space-3); box-sizing: border-box; width: min(520px, calc(100vw - 32px)); padding: 10px 10px 10px 16px; font-size: var(--type-row); color: var(--tone-primary); }
  .point-note p { flex: 1; margin: 0; }
  .chat-add { display: inline-flex; }
  .chat-add-menu {
    min-width: 220px;
    display: flex;
    flex-direction: column;
    padding: 6px;
    background: var(--cv-surface);
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
    box-shadow: var(--cv-shadow-float);
  }
  .chat-add-item {
    display: flex;
    align-items: center;
    width: 100%;
    gap: 6px;
    min-height: 32px;
    padding: 6px 14px;
    background: none;
    border: none;
    border-radius: var(--cv-r-pill);
    color: var(--cv-quiet-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    font-weight: var(--cv-weight-label);
    line-height: var(--cv-leading-control);
    text-align: left;
    cursor: pointer;
  }
  .chat-add-row { display: flex; }
  .chat-add-row .chat-add-item { flex: 1; white-space: nowrap; }
  /* The shared menu rule in app.css wins with width 100%, so a max-width holds this button to its words. */
  .chat-add-item.chat-add-keys { flex: none; max-width: max-content; padding-inline: 10px; font-size: var(--cv-type-caption); color: var(--cv-t3); }
  .chat-add-item:focus-visible { color: var(--cv-ink); background: var(--cv-control); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .chat-add-item:hover:not(:disabled) { color: var(--cv-ink); background: var(--cv-control); } }
  .chat-add-item:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }
  .chat-add-item:disabled { color: var(--cv-t3); cursor: default; }
  .chat-add-item svg {
    width: 16px;
    height: 16px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
    color: var(--cv-quiet-ink);
  }
  .chat-add-item:hover svg { color: var(--cv-ink); }
  .chat-add-count {
    margin-inline-start: auto;
    font-size: var(--cv-type-caption);
    font-variant-numeric: tabular-nums;
    color: var(--cv-t3);
  }
</style>
