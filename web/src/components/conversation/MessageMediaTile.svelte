<script lang="ts">
  import { readSvgPicture } from "../../lib/chatMediaPreview";
  import type { MediaItem } from "../../lib/conversation/messageParts";
  import { messageMediaFrame } from "../../lib/mediaFrame";
  import { observeVisibleContent, resetVisibleContentHeight } from "../../lib/visibleContent";
  import FileWait from "../FileWait.svelte";
  import ChatMediaImage from "./ChatMediaImage.svelte";

  let { item, backdrop, inGrid = false, more = 0, onOpen }: {
    item: MediaItem;
    /** This browser's own copy of the picture, under the stored one while that loads. */
    backdrop?: string;
    inGrid?: boolean;
    /** How many more pictures the message has after this tile. */
    more?: number;
    onOpen: (item: MediaItem, from: HTMLElement) => void;
  } = $props();

  let host: HTMLElement;
  let visible = $state(false);
  function visibility(element: HTMLElement, _identity: string) {
    const stop = observeVisibleContent(element, next => { visible = next; });
    return { destroy: stop, update() { resetVisibleContentHeight(element); } };
  }
  const frame = $derived(messageMediaFrame(item.size));
  /** The small copy is at most 640px on its longest side, too few pixels for a long picture. */
  const smallCopyFits = $derived.by(() => {
    if (item.outgoing) return false;
    const own = item.size ? item.size.width / item.size.height : 1;
    return own >= .5 && own <= 3;
  });

  let svg = $state<{ href: string; picture: string | null; failed: boolean } | null>(null);
  let attempt = $state(0);
  $effect(() => {
    if (!item.chatSvg || !visible) return;
    attempt;
    const { href } = item;
    const controller = new AbortController();
    readSvgPicture(href, controller.signal)
      .then(picture => { if (!controller.signal.aborted) svg = { href, picture, failed: false }; })
      .catch(() => { if (!controller.signal.aborted) svg = { href, picture: null, failed: true }; });
    return () => controller.abort();
  });
  const ownSvg = $derived(svg?.href === item.href ? svg : null);
  const pictureHref = $derived(item.chatSvg ? ownSvg?.picture ?? null : item.href);

  let measuredDuration = $state<{ href: string; seconds: number } | null>(null);
  const duration = $derived(measuredDuration?.href === item.href ? measuredDuration.seconds : 0);
  function clock(seconds: number) {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  }
</script>

{#snippet marks()}
  {#if item.kind === "video"}
    <span class="message-media-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z" /></svg></span>
    {#if Number.isFinite(duration) && duration > 0}<span class="message-media-tag message-media-duration">{clock(duration)}</span>{/if}
  {/if}
  {#if more > 0}<span class="message-media-more" aria-hidden="true">+{more}</span>
  {:else if frame.seeAll && !inGrid}<span class="message-media-tag message-media-see-all" aria-hidden="true">See all</span>{/if}
{/snippet}

<div class="message-media" class:in-grid={inGrid} class:cut-tall={frame.cut === "tall"} bind:this={host} use:visibility={item.href}
  data-message-media={item.kind} data-media-frame={frame.kind} style={frame.style}
  data-conversation-file-name={item.fileName ?? undefined} data-local-media={item.sending ? item.kind : undefined}>
  {#if item.sending}
    <div class="message-media-picture">
      {#if item.kind === "image"}
        <img src={item.href} alt={item.label} />
      {:else}
        <video src={`${item.href}#t=0.1`} preload="metadata" muted playsinline tabindex="-1" aria-label={item.label}></video>
      {/if}
      {#if item.sending.progress === null}{@render marks()}
      {:else}
        <span class="message-media-sending" role="progressbar" aria-label={`Uploading ${item.label}`}
          aria-valuemin="0" aria-valuemax="100" aria-valuenow={item.sending.progress}>{item.sending.progress}%</span>
      {/if}
    </div>
  {:else}
    <button type="button" class="message-media-picture" data-media-open={item.kind}
      aria-label={`${item.kind === "video" ? "Play" : "Open"} ${item.label}${more > 0 ? `, and ${more} more` : ""}`}
      onclick={event => onOpen(item, event.currentTarget)}>
      {#if backdrop}
        {#if item.kind === "image"}<img src={backdrop} alt="" aria-hidden="true" />
        {:else}<video src={`${backdrop}#t=0.1`} preload="metadata" muted playsinline tabindex="-1" aria-hidden="true"></video>{/if}
      {/if}
      {#if visible && pictureHref}
        <ChatMediaImage href={pictureHref} kind={item.kind} alt={item.label} outgoing={item.outgoing}
          preview={smallCopyFits} hasBackdrop={Boolean(backdrop)} inView={() => host?.dataset.visibleContentState === "active"}
          onDuration={seconds => { measuredDuration = { href: item.href, seconds }; }} />
      {:else if ownSvg?.failed}
        <FileWait name={item.label} load={`${item.href}\n${attempt}`} waiting={false} failed cover={false} inButton
          reason="It was moved or deleted, or the connection was lost." onAgain={() => { svg = null; attempt += 1; }} />
      {/if}
      {@render marks()}
    </button>
  {/if}
</div>

<style>
  .message-media {
    flex: none;
    min-width: 0;
    max-width: 100%;
    width: min(var(--msg-box-w), var(--msg-box-h) * var(--media-shape), var(--media-w));
    aspect-ratio: var(--media-shape);
    --message-media-radius: var(--msg-radius);
  }
  .message-media[data-media-frame="small"] { width: var(--media-w); --message-media-radius: 10px; }
  .message-media[data-media-frame="fixed"] { width: var(--msg-box-w); aspect-ratio: auto; height: var(--msg-box-h); }
  .message-media.in-grid { width: 100%; height: auto; aspect-ratio: var(--message-media-shape); --message-media-radius: 10px; }
  .message-media-picture {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    border-radius: var(--message-media-radius);
    background: var(--cv-well);
    overflow: hidden;
    line-height: 0;
  }
  button.message-media-picture { cursor: zoom-in; }
  .message-media-picture::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px var(--cv-media-edge, var(--media-edge));
    pointer-events: none;
  }
  .message-media-picture:focus { outline: 0; }
  .message-media-picture:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }
  /* The grid cuts its corners, and it would cut a ring outside the picture too. */
  .in-grid .message-media-picture:focus-visible { outline-offset: calc(var(--cv-focus-width) * -1); }
  .message-media-picture > :global(:is(img, video)) {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
  }
  .cut-tall .message-media-picture > :global(:is(img, video)) { object-position: top; }
  .message-media[data-media-frame="fixed"]:not(.in-grid) .message-media-picture > :global(:is(img, video)) { object-fit: scale-down; }
  .message-media-picture > :global([data-media-reveal]) { transition: opacity var(--motion-base) var(--motion-ease); }
  .message-media-picture > :global([data-media-reveal]:not([data-media-loaded])) { opacity: 0; }

  .message-media-play {
    position: absolute;
    inset: 50% auto auto 50%;
    translate: -50% -50%;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: var(--media-play-fill);
    box-shadow: inset 0 0 0 var(--border-hairline) var(--media-play-edge);
    color: var(--media-overlay-text);
    pointer-events: none;
  }
  .message-media-play svg { width: 24px; height: 24px; fill: currentColor; }
  /* The box says that the video did not come, so its play sign steps aside. */
  .message-media-picture:has(> :global(:is([data-file-wait="late"], [data-file-wait="failed"]))) > :is(.message-media-play, .message-media-tag) { display: none; }
  .message-media-tag {
    position: absolute;
    bottom: 8px;
    border-radius: 999px;
    color: var(--media-overlay-text);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .message-media-duration { left: 8px; padding: 0 8px; line-height: 20px; background: var(--media-duration-fill); }
  .message-media-see-all { right: 8px; padding: 0 9px; line-height: 22px; background: var(--media-viewer-fill); }
  .message-media-more, .message-media-sending {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--media-overlay-text);
    font-variant-numeric: tabular-nums;
  }
  .message-media-more { background: rgb(0 0 0 / 55%); font-size: 22px; font-weight: 600; line-height: 1; }
  .message-media-sending { background: rgb(0 0 0 / 45%); font-size: 13px; line-height: 20px; }
  @media (prefers-reduced-motion: reduce) { .message-media-picture > :global([data-media-reveal]) { transition: none; } }
</style>
