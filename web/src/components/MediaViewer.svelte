<script lang="ts">
  import { closeMediaViewer, mediaViewer, moveMediaViewer } from "../lib/mediaViewer.svelte";
  import AnswersSheet from "./AnswersSheet.svelte";
  import FileWait from "./FileWait.svelte";
  import { readSvgPicture } from "../lib/chatMediaPreview";
  import { arrive, leave } from "../lib/motion/presence";

  /** A picture this much taller than wide opens wide and scrolls. */
  const LONG_PICTURE = 1.6;
  const SWIPE_PIXELS = 50;

  let closeButton = $state<HTMLButtonElement>();
  let viewed = $derived(mediaViewer.viewed);
  let item = $derived(viewed ? viewed.items[viewed.at] : null);
  let media = $derived(item?.kind === "answers" ? null : item);
  let several = $derived((viewed?.items.length ?? 0) > 1);
  let open = $derived(viewed !== null);
  let progress = $state<"waiting" | "shown" | "failed">("waiting");
  let attempt = $state(0);
  let long = $state(false);
  let svgPicture = $state<string | null>(null);
  let href = $derived(media?.chatSvg ? svgPicture : media?.href ?? null);
  $effect.pre(() => { item; attempt; progress = "waiting"; long = false; });
  const shown = () => { progress = "shown"; };
  const failed = () => { progress = "failed"; };
  function pictureShown(event: Event) {
    const picture = event.currentTarget as HTMLImageElement;
    long = picture.naturalHeight / picture.naturalWidth > LONG_PICTURE;
    shown();
  }
  $effect(() => {
    attempt;
    svgPicture = null;
    if (!media?.chatSvg) return;
    const controller = new AbortController();
    readSvgPicture(media.href, controller.signal)
      .then(picture => { if (!controller.signal.aborted) svgPicture = picture; })
      .catch(() => { if (!controller.signal.aborted) failed(); });
    return () => controller.abort();
  });

  $effect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.classList.add("media-viewer-open");
    closeButton?.focus();
    const onKey = (event: KeyboardEvent) => {
      // The browser goes back with a modifier, and a video that has the focus seeks.
      const taken = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target instanceof HTMLVideoElement
        // The sidebar beside the view keeps its own arrow keys.
        || (event.target !== document.body && !root.querySelector("[data-media-viewer]")?.contains(event.target as Node));
      const move = !several || taken ? null : event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
      if (event.key !== "Escape" && move === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (move === null) closeMediaViewer();
      else moveMediaViewer(move);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("hashchange", closeMediaViewer);
    return () => {
      root.classList.remove("media-viewer-open");
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("hashchange", closeMediaViewer);
    };
  });

  function backdrop(event: MouseEvent) {
    if (event.target === event.currentTarget) closeMediaViewer();
  }
  let touch: { x: number; y: number } | null = null;
  function touchStart(event: TouchEvent) {
    // Two fingers zoom the page, and that is not a swipe.
    touch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }
  function touchEnd(event: TouchEvent) {
    if (!touch || !several) return;
    const across = event.changedTouches[0].clientX - touch.x;
    const down = event.changedTouches[0].clientY - touch.y;
    touch = null;
    if (Math.abs(across) > SWIPE_PIXELS && Math.abs(across) > Math.abs(down)) moveMediaViewer(across < 0 ? 1 : -1);
  }
</script>

{#if viewed && item}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="media-viewer" role="dialog" aria-modal="true" aria-label={item.label} tabindex="-1"
    data-media-viewer onclick={backdrop} in:arrive={{ from: { opacity: 0 } }} out:leave={{ to: { opacity: 0 } }}>
    <div class="media-viewer-bar">
      <span class="media-viewer-name">{item.label}</span>
      {#if several}<span class="media-viewer-count" role="status" data-media-viewer-count>{viewed.at + 1} of {viewed.items.length}</span>{/if}
      {#if media}<a class="media-viewer-button" href={media.href} download={media.downloadName} aria-label={`Download ${item.label}`}>
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.5v9M6 9l4 4 4-4M4.5 16h11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </a>{/if}
      <button bind:this={closeButton} type="button" class="media-viewer-button" aria-label="Close" onclick={closeMediaViewer}>
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
      </button>
    </div>
    {#key `${viewed.at}\n${attempt}`}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="media-viewer-stage" class:answers={item.kind === "answers"} class:long onclick={backdrop} ontouchstart={touchStart} ontouchend={touchEnd}>
      {#if item.kind === "answers"}
        <AnswersSheet going={item.going()} />
      {:else}
      {#if item.kind === "video"}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video class="media-viewer-media" class:unseen={progress !== "shown"} src={item.href} controls autoplay playsinline aria-label={item.label}
          onloadedmetadata={shown} onsuspend={shown} onerror={failed}></video>
      {:else if href}
        <img class="media-viewer-media" class:unseen={progress !== "shown"} src={href} alt={item.label} onload={pictureShown} onerror={failed} />
      {/if}
      <FileWait shape={item.kind} name={item.label} load={`${item.href}\n${attempt}`} waiting={progress === "waiting"} failed={progress === "failed"} cover={false} onAgain={() => { attempt += 1; }}
        reason="It was moved or deleted, this browser cannot open it, or the connection was lost." />
      {/if}
    </div>
    {/key}
    {#if several}
      <div class="media-viewer-moves">
        <button type="button" class="media-viewer-button" aria-label="Previous" onclick={() => moveMediaViewer(-1)}>
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12 4.5 6.5 10l5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button type="button" class="media-viewer-button" aria-label="Next" onclick={() => moveMediaViewer(1)}>
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 4.5l5.5 5.5L8 15.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  :global(html.media-viewer-open), :global(html.media-viewer-open body) { overflow: hidden; }
  .media-viewer {
    position: fixed; inset: 0; z-index: var(--media-viewer-layer);
    display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
    background: var(--media-viewer-fill);
    backdrop-filter: blur(var(--media-viewer-blur));
    -webkit-backdrop-filter: blur(var(--media-viewer-blur));
  }
  .media-viewer:focus { outline: 0; }
  .media-viewer-bar { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); }
  .media-viewer-name {
    flex: 1; min-width: 0; color: var(--media-overlay-text); font-weight: var(--weight-title);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .media-viewer-count { flex: none; color: var(--media-overlay-text); opacity: .7; font-size: var(--type-small); font-variant-numeric: tabular-nums; }
  .media-viewer-moves { display: flex; justify-content: center; gap: var(--space-4); padding: 0 0 var(--space-4); }
  .media-viewer-button {
    display: inline-grid; place-items: center; flex: none;
    width: var(--media-viewer-button-size); height: var(--media-viewer-button-size);
    padding: 0; border: 0; border-radius: var(--radius-pill);
    background: var(--media-viewer-button-fill); color: var(--media-overlay-text); cursor: pointer;
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .media-viewer-button:hover { background-image: var(--interaction-hover); } }
  .media-viewer-button:focus { outline: 0; }
  .media-viewer-button:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: var(--focus-offset); }
  .media-viewer-button svg { width: calc(var(--space-5) - var(--space-1)); height: calc(var(--space-5) - var(--space-1)); }
  .media-viewer-media.unseen { opacity: 0; }
  .media-viewer-stage { position: relative; --file-wait-ink: var(--media-overlay-text); display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; min-height: 0; padding: var(--space-4) var(--space-7) var(--space-7); }
  .media-viewer-media {
    display: block; max-width: 100%; max-height: 100%;
    width: auto; height: auto; object-fit: contain; border-radius: var(--radius-md);
  }
  .media-viewer:has(.media-viewer-moves) .media-viewer-stage { padding-bottom: var(--space-4); }
  .media-viewer-stage.long { overflow-y: auto; grid-template-rows: auto; place-items: start center; }
  .media-viewer-stage.long .media-viewer-media { width: min(520px, 100%); max-height: none; }
  .media-viewer-stage.answers { padding-inline: var(--space-4); }
  @media (max-width: 600px) {
    .media-viewer-stage:not(.answers) { padding: 0 0 var(--space-6); }
    .media-viewer-media { border-radius: 0; }
  }
</style>
