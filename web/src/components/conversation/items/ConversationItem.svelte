<script lang="ts">
  /** The one line of everything in a chat that is not a message and not a "Worked for" line.
   *  A line opens its card or follows its link. A deleted destination leaves plain text. */
  import { copyToClipboard } from "../../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../../lib/copiedMark";
  import { linkLabels } from "../../../lib/markdownLinks";
  import { untrack, type Snippet } from "svelte";
  import { openedLine } from "../../../lib/conversation/openedRows";
  import LinkedText from "../../LinkedText.svelte";
  import ItemIcon, { type ItemIconName, type ToolGlyph } from "./ItemIcon.svelte";
  import ItemRing from "./ItemRing.svelte";

  let {
    icon = undefined,
    mark = undefined,
    glyph = null,
    status = "done",
    turning = true,
    label,
    href = undefined,
    preview = null,
    previewLiteral = false,
    previewTitle = undefined,
    ended = null,
    failed = false,
    part = "",
    open: heldOpen = undefined,
    onToggle = undefined,
    details = undefined,
    detailsOutput = undefined,
    copyText = undefined,
    nested = false,
    ...attributes
  }: {
    icon?: ItemIconName;
    /** A picture in place of the icon, such as the logo of a service. */
    mark?: Snippet;
    glyph?: ToolGlyph | null;
    status?: "done" | "running" | "waiting";
    turning?: boolean;
    label: string;
    /** A null link means the destination was deleted. */
    href?: string | null;
    preview?: string | null;
    previewLiteral?: boolean;
    previewTitle?: string;
    ended?: string | null;
    /** The thing went wrong, and the closed line must show it. */
    failed?: boolean;
    /** Names the line where one row draws more than one. */
    part?: string;
    /** Only for a caller that must know that the line is open. */
    open?: boolean;
    onToggle?: () => void;
    /** The card. Without it the card shows the words of the line whole. */
    details?: Snippet;
    /** Words that people or agents said, always in view. The words of a system line are `details`. */
    detailsOutput?: string;
    copyText?: () => string;
    nested?: boolean;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();

  const uid = $props.id();
  const detailsId = `cv-item-details-${uid}`;
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  // The question and its answer are two lines to the memory, so an answered line starts closed.
  const line = openedLine(() => status === "waiting" ? `${part}?` : part);
  const open = $derived(href === undefined && (heldOpen ?? line.open));
  let drawn = $state(untrack(() => open));
  $effect.pre(() => {
    if (open) drawn = true;
  });

  async function copy(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    copied = await copyToClipboard(copyText?.() ?? "");
    if (copied) {
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (copied = false), COPIED_MARK_MS);
    }
  }
</script>

{#snippet sentence()}
  {#if status === "done"}
    <span class="cv-item-icon-slot">{#if mark}{@render mark()}{:else}<ItemIcon name={icon} {glyph} />{/if}</span>
  {:else}
    <ItemRing {turning} />
  {/if}
  <span class="cv-item-label">{linkLabels(label)}</span>
  {#if preview}<span class="cv-item-preview" class:is-literal={previewLiteral} title={previewLiteral ? previewTitle ?? preview : linkLabels(previewTitle ?? preview)} data-conversation-item-preview>{previewLiteral ? preview : linkLabels(preview)}</span>{/if}
  {#if ended}<span class="cv-item-ended" data-conversation-item-ended>{ended}</span>{/if}
{/snippet}

<div class="cv-item" class:is-nested={nested} class:is-open={open} class:is-waiting={status === "waiting"} class:is-failed={failed} data-conversation-item {...attributes}>
  {#if href === null}
    <span class="cv-item-row">{@render sentence()}</span>
  {:else if href !== undefined}
    <a class="cv-item-row" {href}>{@render sentence()}</a>
  {:else}
    <button type="button" class="cv-item-row disclosure-row" aria-expanded={open} aria-controls={detailsId} onclick={() => (onToggle ?? line.toggle)()}>{@render sentence()}</button>
    <div id={detailsId} class="cv-item-details" role="region" aria-label={label} inert={!open}>
      <div class="cv-item-details-inner">
        {#if drawn}
          {#if details}{@render details()}
          {:else if detailsOutput !== undefined}<pre>{detailsOutput}</pre>
          {:else if previewLiteral && preview}<pre>{preview}</pre>
          {:else}<div class="cv-item-words"><LinkedText text={preview ?? label} /></div>{/if}
        {/if}
      </div>
    </div>
    {#if copyText}
      <button type="button" class="cv-item-copy" aria-label={copied ? "Copied" : "Copy"} tabindex={open ? 0 : -1} onclick={copy} data-conversation-item-copy>
        <ItemIcon name={copied ? "check" : "copy"} size={14} />
      </button>
    {/if}
  {/if}
</div>

<style>
  .cv-item {
    position: relative;
    min-width: 0;
    margin: 0 calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border-radius: var(--cv-r-lg);
    transition: background-color var(--cv-dur-expand) var(--cv-ease-out), margin-bottom var(--cv-dur-expand) var(--cv-ease-out);
  }
  .cv-item.is-open { background: var(--cv-well); margin-bottom: var(--cv-s1); }
  .cv-item.is-nested { margin: 0; padding: 0; }
  .cv-item.is-nested > .cv-item-row { width: 100%; height: 28px; margin: 0; }
  .cv-item.is-nested.is-open { background: var(--cv-control); }

  .cv-item-row {
    display: flex;
    align-items: center;
    gap: var(--cv-s2);
    box-sizing: border-box;
    width: calc(100% + var(--cv-s4));
    min-width: 0;
    height: 32px;
    margin: 0 calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: transparent;
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    line-height: var(--cv-leading-control);
    font-weight: var(--cv-weight-body);
    letter-spacing: normal;
    text-align: start;
    text-decoration: none;
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  span.cv-item-row { cursor: default; }
  @media (hover: hover) {
    .cv-item-row:not(span):hover .cv-item-label { color: var(--cv-ink); }
    .cv-item-row:not(span):hover .cv-item-preview { color: var(--cv-t3); }
  }
  .cv-item-row:focus-visible .cv-item-label { color: var(--cv-ink); }
  .cv-item-row:focus-visible .cv-item-preview { color: var(--cv-t3); }
  .cv-item-row:focus-visible {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: calc(var(--cv-focus-width) * -1);
  }
  .cv-item.is-open > .cv-item-row {
    border-radius: var(--cv-r-lg) var(--cv-r-lg) var(--cv-r-md) var(--cv-r-md);
    padding-right: 40px;
  }

  .cv-item-icon-slot { flex: none; display: flex; width: var(--cv-mark-slot); height: var(--cv-mark-slot); color: var(--cv-t3); }
  .cv-item-label {
    flex: none;
    white-space: nowrap;
    color: var(--cv-narration-ink);
  }
  .cv-item-label:last-child { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cv-item.is-waiting .cv-item-row .cv-item-label { color: var(--cv-accent); }
  .cv-item.is-failed > .cv-item-row > :is(.cv-item-icon-slot, .cv-item-ended) { color: var(--cv-failure-ink); }
  .cv-item-preview {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 420px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--cv-system-ink);
  }
  .cv-item-preview.is-literal { font-family: var(--cv-mono); font-size: var(--cv-type-caption); }
  .cv-item-ended {
    flex: none;
    white-space: nowrap;
    color: var(--cv-system-ink);
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
    font-variant-numeric: tabular-nums;
  }

  .cv-item-details {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    visibility: hidden;
    transition:
      grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),
      opacity var(--cv-dur-expand) var(--cv-ease-out),
      visibility 0s linear var(--cv-dur-expand);
  }
  .cv-item.is-open > .cv-item-details {
    grid-template-rows: 1fr;
    opacity: 1;
    visibility: visible;
    transition:
      grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),
      opacity var(--cv-dur-expand) var(--cv-ease-out);
  }
  .cv-item-details-inner { min-height: 0; overflow: hidden; }
  .cv-item-details-inner > :global(pre) {
    margin: var(--cv-s2) var(--cv-s4) var(--cv-s2) var(--cv-s5);
    max-height: 216px;
    overflow: auto;
    color: var(--cv-t3);
    font-family: var(--cv-mono);
    font-size: var(--cv-type-output);
    line-height: var(--cv-leading-output);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .cv-item-details-inner > :global(.cv-item-words) {
    margin: 6px var(--cv-s4) 9px var(--cv-s5);
    max-width: 600px;
    color: var(--cv-t3);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    overflow-wrap: anywhere;
  }
  .cv-item-details-inner > :global(.cv-item-form) {
    margin: var(--cv-s2) var(--cv-s4) var(--cv-s4) var(--cv-s5);
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    overflow-wrap: anywhere;
  }
  .cv-item-details-inner :global(.cv-item-next) { display: flex; margin: var(--cv-s2) var(--cv-s4) var(--cv-s3) var(--cv-s5); }

  .cv-item-copy {
    position: absolute;
    top: var(--cv-s1);
    right: var(--cv-s1);
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--cv-r-md);
    background: transparent;
    color: var(--cv-t3);
    cursor: pointer;
    opacity: 0;
    visibility: hidden;
    transition: opacity var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .cv-item-copy:hover { background: var(--cv-control); color: var(--cv-t1); } }
  .cv-item-copy:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .cv-item.is-open > .cv-item-copy { opacity: 1; visibility: visible; }
  @media (pointer: coarse) {
    .cv-item-copy { width: 32px; height: 32px; top: 0; right: 0; }
    .cv-item-copy :global(svg) { width: 16px; height: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .cv-item, .cv-item-row, .cv-item-details, .cv-item.is-open > .cv-item-details, .cv-item-copy { transition: none; }
  }
</style>
