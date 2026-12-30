<script lang="ts">
  import { contextMenu, pointerAnchor, type MenuPoint } from "../../../lib/contextMenu";
  import { floatingPanel } from "../../../lib/floatingPanel";
  import { moveMenuFocus } from "../../../lib/menuKeys";
  import { POP_AWAY } from "../../../lib/motion/presence";
  import { popoverIn, popoverOut } from "../../../lib/motion/popover";

  let { open = $bindable(false), root = $bindable(null), disabled, fileCount, onFile, onPoint, onCommand }: {
    open?: boolean;
    root?: HTMLDivElement | null;
    disabled: boolean;
    fileCount: number;
    onPoint?: () => void;
    onFile: () => void;
    onCommand?: () => void;
  } = $props();
  let point = $state<MenuPoint | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);

  /** Up and Down go from the + into the menu, and on through its rows. */
  function onkeydown(event: KeyboardEvent): void {
    if (open) moveMenuFocus(event, [...root?.querySelectorAll<HTMLElement>("[role='menuitem']:not(:disabled)") ?? []]);
  }
</script>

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

      {#if onPoint}
        <button type="button" class="chat-add-item" role="menuitem" data-point-preview {disabled}
          onclick={() => { open = false; onPoint?.(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M9 12h6m-3-3v6" /></svg>
          <span>Point at preview</span>
          <span class="chat-add-count">⌥⇧S</span>
        </button>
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
</div>

<style>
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
