<script lang="ts">
  /** One picture or film of a strip. A press opens it. */
  import { readSvgPicture } from "../lib/chatMediaPreview";
  import type { MediaSize } from "../lib/mediaFrame";
  import type { StripItem } from "../lib/mediaViewer.svelte";
  import type { PictureBox } from "../lib/pictureSize";
  import LoadingShape from "./LoadingShape.svelte";
  import FileWait from "./FileWait.svelte";
  import ChatMediaImage from "./conversation/ChatMediaImage.svelte";

  let { item, box, loads, onScreen, still = false, backdrop, original = false, onSize, onOpen }: {
    item: StripItem;
    box: PictureBox;
    /** The strip wants the picture now. */
    loads: boolean;
    /** Whether the strip is on the screen at this moment. */
    onScreen: () => boolean;
    still?: boolean;
    /** This browser's own copy of the picture, under the stored one while that loads. */
    backdrop?: string;
    original?: boolean;
    onSize: (size: MediaSize) => void;
    onOpen: (from: HTMLElement) => void;
  } = $props();

  /** The small copy is at most 640px on its longest side, too few pixels for a long picture. */
  const smallCopyFits = $derived.by(() => {
    if (item.outgoing || original) return false;
    const own = item.size ? item.size.width / item.size.height : 1;
    return own >= .4 && own <= 3;
  });

  let svg = $state<{ href: string; picture: string | null; failed: boolean } | null>(null);
  let attempt = $state(0);
  $effect(() => {
    if (!item.chatSvg || !loads) return;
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
    <span class="picture-tile-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z" /></svg></span>
    {#if Number.isFinite(duration) && duration > 0}<span class="picture-tile-tag">{clock(duration)}</span>{/if}
  {:else if box.cut}<span class="picture-tile-tag" aria-hidden="true">See all</span>{/if}
{/snippet}

<div class="picture-tile" data-message-media={item.kind} style:height={`${box.height}px`}
  data-conversation-file-name={item.fileName ?? undefined} data-local-media={item.sending ? item.kind : undefined}>
  {#if item.sending}
    <div class="picture-tile-picture">
      {#if item.kind === "image"}
        <img src={item.href} alt={item.label} />
      {:else}
        <video src={`${item.href}#t=0.1`} preload="metadata" muted playsinline tabindex="-1" aria-label={item.label}></video>
      {/if}
      {#if item.sending.progress === null}{@render marks()}
      {:else}
        <span class="picture-tile-sending" role="progressbar" aria-label={`Uploading ${item.label}`}
          aria-valuemin="0" aria-valuemax="100" aria-valuenow={item.sending.progress}>{item.sending.progress}%</span>
      {/if}
    </div>
  {:else}
    <button type="button" class="picture-tile-picture" data-media-open={item.kind} tabindex={still ? -1 : undefined}
      aria-label={`${item.kind === "video" ? "Play" : "Open"} ${item.label}`}
      onclick={event => onOpen(event.currentTarget)}>
      {#if backdrop}
        {#if item.kind === "image"}<img src={backdrop} alt="" aria-hidden="true" />
        {:else}<video src={`${backdrop}#t=0.1`} preload="metadata" muted playsinline tabindex="-1" aria-hidden="true"></video>{/if}
      {/if}
      {#if loads && pictureHref}
        <ChatMediaImage href={pictureHref} kind={item.kind} alt={item.label} outgoing={item.outgoing}
          preview={smallCopyFits} hasBackdrop={Boolean(backdrop)} inView={onScreen} {onSize}
          onDuration={seconds => { measuredDuration = { href: item.href, seconds }; }} />
      {:else if ownSvg?.failed}
        <FileWait name={item.label} load={`${item.href}\n${attempt}`} waiting={false} failed cover={false} inButton
          reason="It was moved or deleted, or the connection was lost." onAgain={() => { svg = null; attempt += 1; }} />
      {/if}
      {#if !backdrop}<LoadingShape shape={item.kind} />{/if}
      {@render marks()}
    </button>
  {/if}
</div>

<style>
  .picture-tile { width: 100%; }
  .picture-tile-picture {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: var(--cv-well);
    overflow: hidden;
    line-height: 0;
  }
  button.picture-tile-picture { cursor: zoom-in; }
  .picture-tile-picture::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px var(--cv-media-edge, var(--media-edge));
    pointer-events: none;
  }
  .picture-tile-picture:focus { outline: 0; }
  .picture-tile-picture:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }
  .picture-tile-picture > :global(:is(img, video)) {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
  }
  .picture-tile-picture > :global([data-media-reveal]) { transition: opacity var(--motion-base) var(--motion-ease); }
  .picture-tile-picture > :global([data-media-reveal]:not([data-media-loaded])) { opacity: 0; }

  .picture-tile-play {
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
  .picture-tile-play svg { width: 24px; height: 24px; fill: currentColor; }
  /* The box says that the video did not come, so its play sign steps aside. */
  .picture-tile-picture:has(> :global(:is([data-file-wait="late"], [data-file-wait="failed"]))) > :is(.picture-tile-play, .picture-tile-tag) { display: none; }
  .picture-tile-tag {
    position: absolute;
    bottom: 8px;
    left: 8px;
    padding: 0 8px;
    border-radius: 999px;
    background: var(--media-duration-fill);
    color: var(--media-overlay-text);
    font-size: 12px;
    line-height: 20px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .picture-tile-sending {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--media-overlay-text);
    font-variant-numeric: tabular-nums;
  }
  .picture-tile-sending { background: rgb(0 0 0 / 45%); font-size: 13px; line-height: 20px; }
  @media (prefers-reduced-motion: reduce) { .picture-tile-picture > :global([data-media-reveal]) { transition: none; } }
</style>
