<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    on = false,
    held = false,
    dim = false,
    disabled = false,
    attributes = {},
    onclick,
    icon,
    label,
    email,
    detail,
    trailing
  }: {
    on?: boolean;
    held?: boolean;
    dim?: boolean;
    disabled?: boolean;
    attributes?: Record<string, string | undefined>;
    onclick: () => void;
    icon?: Snippet;
    label: string;
    email?: string;
    detail?: string;
    trailing?: Snippet;
  } = $props();
</script>

<button
  type="button"
  class="picker-rail-row"
  class:on
  class:held
  class:dim
  {disabled}
  tabindex="-1"
  data-listbox-picker-action
  onmousedown={(event) => event.preventDefault()}
  {onclick}
  {...attributes}
>
  {#if icon}{@render icon()}{/if}
  <span class="picker-rail-row-copy">
    <span class="picker-rail-row-label" title={label.includes("@") ? [label, attributes.title].filter(Boolean).join(" · ") : undefined}>{label}</span>
    {#if email}<span class="picker-rail-row-detail account-email" title={[email, attributes.title].filter(Boolean).join(" · ")}>{email}</span>{/if}
    {#if detail}<span class="picker-rail-row-detail">{detail}</span>{/if}
  </span>
  {#if trailing}{@render trailing()}{/if}
</button>

<style>
  .picker-rail-row {
    display: flex; align-items: center; gap: var(--space-2); width: 100%; background: transparent;
    border: 0; color: var(--text-faint); cursor: pointer; font-family: var(--font-mono);
    font-size: var(--type-xs); padding: var(--space-2) var(--space-3); text-align: left; white-space: nowrap;
  }
  .picker-rail-row-copy { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .picker-rail-row-label, .picker-rail-row-detail { overflow: hidden; text-overflow: ellipsis; }
  .picker-rail-row-detail { max-width: 110px; color: var(--text-faint); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .picker-rail-row:hover { background-image: var(--interaction-hover); color: var(--text-muted); } }
  .picker-rail-row.held { color: var(--text-strong); }
  .picker-rail-row.on { background: var(--surface-recessed); color: var(--text-strong); }
  .picker-rail-row.dim { color: var(--text-faintest); opacity: .45; }
  .picker-rail-row.dim:hover { background: transparent; color: var(--text-faintest); }
  .picker-rail-row.dim :global(.model-picker-mark:not(.picture)) { filter: grayscale(1); }
  :global(.listbox-picker-panel[aria-busy="true"]) .picker-rail-row { cursor: progress; opacity: .55; }
</style>
