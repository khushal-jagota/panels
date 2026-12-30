<script lang="ts">
  import FileUnavailable from "./FileUnavailable.svelte";
  import EmbeddedMediaPreview from "./EmbeddedMediaPreview.svelte";
  import { openMediaViewer } from "../lib/mediaViewer.svelte";
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import LoadingShape from "./LoadingShape.svelte";
  import FileWait from "./FileWait.svelte";
  import { observeVisibleContent, resetVisibleContentHeight } from "../lib/visibleContent";
  import type { FilePreviewTarget } from "../lib/filePreview";
  import {
    markdownExpansionFor,
    resolvePreview
  } from "../lib/filePreview";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import { readManagedFile } from "../lib/managedFileRead";
  import { mediaSizeOf, type MediaSize } from "../lib/mediaFrame";
  import { pictureBoxStyle } from "../lib/pictureSize";

  import { readLinkedMedia } from "../lib/chatMediaPreview";
  import ChatMediaImage from "./conversation/ChatMediaImage.svelte";

  let {
    target,
    mode = "embedded",
    depth = 0,
    visited = [],
    linkText,
    mediaSize = null,
    chatMedia = false
  }: {
    target: FilePreviewTarget;
    mode?: "embedded" | "full";
    depth?: number;
    visited?: string[];
    linkText?: string;
    mediaSize?: MediaSize | null;
    chatMedia?: boolean;
  } = $props();

  const MEDIA_FETCH_FAILED = "file fetch failed";

  let visible = $state(false);
  let host: HTMLElement;
  const inView = () => host?.dataset.visibleContentState === "active";
  function visibility(element: HTMLElement, _identity: string) {
    const stop = observeVisibleContent(element, next => { visible = next; }, { canRetain: () => !error });
    return { destroy: stop, update() { resetVisibleContentHeight(element); } };
  }

  let text = $state<string | null>(null);
  let error = $state("");
  const original = $derived(resolvePreview(target));
  const linked = $derived(target.kind === "conversation-file" && target.fileName === undefined);
  let media = $state<{ href: string; kind: "image" | "video"; width?: number; height?: number } | null>(null);
  const resolved = $derived(linked
    ? { ...original, kind: media?.href === original.href ? media.kind : original.kind, label: linkText || original.label }
    : original);

  $effect(() => {
    if (!linked || target.kind !== "conversation-file" || target.mediaKind !== undefined || !visible) return;
    const href = original.href;
    const controller = new AbortController();
    void readLinkedMedia(href, controller.signal).then(hint => {
      if (hint && !controller.signal.aborted) media = { href, ...hint };
    }).catch(() => {});
    return () => controller.abort();
  });
  let expansion = $derived(markdownExpansionFor(resolved, depth, visited));
  let artifactLink = $derived(mode === "embedded" && ["html", "markdown", "text", "table", "pdf"].includes(resolved.kind));
  let shouldFetchText = $derived(resolved.kind === "markdown" && expansion.expandable && !artifactLink);
  let showsMedia = $derived(
    (resolved.kind === "image" || resolved.kind === "video" || resolved.kind === "audio") &&
      !error
  );
  let showsDocument = $derived(shouldFetchText && !error);
  /** A picture, video or sound that did not load. The box keeps its size and says so. The
   *  small player of a sound in a text says it in its own line (EmbeddedMediaPreview). */
  let failedMedia = $derived(Boolean(error) && (resolved.kind === "image" || resolved.kind === "video" || resolved.kind === "audio"));
  let inline = $derived(!showsMedia && !showsDocument && !failedMedia);

  let embeddedMedia = $derived(mode === "embedded" && showsMedia && (resolved.kind === "image" || resolved.kind === "video"));
  let loaded = $state.raw<{ href: string; size: MediaSize } | null>(null);
  const boxStyle = $derived(pictureBoxStyle(mediaSize ?? (media?.href === original.href ? mediaSizeOf(media) : null)
    ?? (loaded?.href === original.href ? loaded.size : null)));
  let measuredDuration = $state<{ href: string; seconds: number } | null>(null);
  let duration = $derived(measuredDuration?.href === resolved.href ? measuredDuration.seconds : 0);
  function clock(seconds: number) {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  }
  function openViewer(event: MouseEvent, kind: "image" | "video") {
    openMediaViewer([{ href: resolved.href, label: resolved.label, kind, downloadName: resolved.label }], 0, event.currentTarget as HTMLElement);
  }

  function onMediaError() {
    error = MEDIA_FETCH_FAILED;
  }
  let shownPlayer = $state("");
  const waitsForPlayer = $derived(visible && !error && shownPlayer !== resolved.href);
  /** The full view's own picture or player can be drawn. A browser that reads no media before
   *  the press says `suspend`, and its player can be used then. */
  function playerShown() { shownPlayer = resolved.href; }
  let attempt = $state(0);
  function again() { error = ""; shownPlayer = ""; attempt += 1; }

  $effect(() => {
    const current = resolved;
    text = null;
    error = "";
    if (!visible || !shouldFetchText) return;
    const controller = new AbortController();
    readManagedFile(current.href, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        text = body;
      })
      .catch((err) => {
        if (!controller.signal.aborted) error = err instanceof Error ? err.message : String(err);
      });
    return () => controller.abort();
  });

</script>

{#snippet openLink(href: string | undefined)}
  <a {href} rel="noopener noreferrer">Open {resolved.label}</a>
{/snippet}

<!-- It fills the viewer (FileDocument), because the file has no size yet. -->
{#snippet fullWait()}
  <FileWait shape={resolved.kind === "image" || resolved.kind === "video" ? resolved.kind : undefined} name={resolved.label} load={`${resolved.href}\n${attempt}`} waiting={waitsForPlayer} onAgain={again} />
{/snippet}

{#snippet nameLink(href: string | undefined)}
  <a data-file-name-link {href} rel="noopener noreferrer">
    Open {resolved.label}
  </a>
{/snippet}

<div
  class={`file-preview file-preview--${mode}${inline ? " file-preview--inline" : ""}${resolved.target.kind !== "external-link" ? " file-preview--managed" : ""}`}
  data-file-preview
  data-file-preview-kind={resolved.kind}
  bind:this={host} use:visibility={resolved.href}
  data-visible-content-failed={Boolean(error) || undefined}
>
  {#if mode === "embedded" && showsMedia && resolved.kind === "audio"}
    {@render nameLink(resolved.previewHref ?? resolved.href)}
  {/if}{#if artifactLink}<a href={resolved.previewHref ?? resolved.href} rel="noopener noreferrer">{linkText || resolved.label}</a>
  {:else if failedMedia}
    <div class:file-preview-media={mode === "embedded"} class="failed-media"
      style={boxStyle} data-file-media-failed>
      <FileWait name={resolved.label} load={resolved.href} waiting={false} failed cover={false} onAgain={again}
        reason="It was moved or deleted, this browser cannot open it, or the connection was lost.">
        {#if linked}<a href={resolved.href} rel="noopener noreferrer">{linkText || resolved.label}</a>{/if}
      </FileWait>
    </div>
  {:else if embeddedMedia && resolved.kind === "image"}
    <button type="button" class="file-preview-media" data-media-open="image"
      style={boxStyle}
      aria-label={`Open ${resolved.label}`} onclick={event => openViewer(event, "image")}>
      {#if visible}
        <ChatMediaImage href={resolved.href} kind="image" alt={resolved.label}
          preview={chatMedia} {inView} onerror={onMediaError} onSize={size => { loaded = { href: resolved.href, size }; }} />
      {/if}
      <LoadingShape shape="image" />
    </button>
  {:else if embeddedMedia && resolved.kind === "video"}
    <button type="button" class="file-preview-media file-preview-media--video" data-media-open="video"
      style={boxStyle}
      aria-label={`Play ${resolved.label}`} onclick={event => openViewer(event, "video")}>
      {#if visible}
        <ChatMediaImage href={resolved.href} kind="video" alt={resolved.label}
          preview={chatMedia} {inView} onerror={onMediaError} onSize={size => { loaded = { href: resolved.href, size }; }}
          onDuration={seconds => { measuredDuration = { href: resolved.href, seconds }; }} />
      {/if}
      <LoadingShape shape="video" />
      <span class="file-preview-media-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z" /></svg></span>
      {#if Number.isFinite(duration) && duration > 0}<span class="file-preview-media-duration">{clock(duration)}</span>{/if}
    </button>
  {:else if !visible && !inline}
    <span aria-hidden="true"></span>
  {:else if showsMedia && resolved.kind === "image"}
    {#key attempt}<img
      class="file-preview-image"
      src={resolved.href}
      alt={resolved.label}
      decoding="async"
      onload={playerShown}
      onerror={onMediaError}
    />
    {/key}{@render fullWait()}
  {:else if showsMedia && resolved.kind === "audio" && mode === "embedded"}
    {#key resolved.href}<EmbeddedMediaPreview href={resolved.href} label={resolved.label} kind="audio" />{/key}
  {:else if showsMedia && resolved.kind === "video"}
    {#key attempt}<!-- svelte-ignore a11y_media_has_caption -->
    <video
      class="file-preview-video"
      src={resolved.href}
      controls
      preload="metadata"
      onloadedmetadata={playerShown}
      onsuspend={playerShown}
      onerror={onMediaError}
    ></video>
    {/key}{@render fullWait()}
  {:else if showsMedia && resolved.kind === "audio"}
    {#key attempt}<audio
      class="file-preview-audio"
      src={resolved.href}
      controls
      preload="metadata"
      onloadedmetadata={playerShown}
      onsuspend={playerShown}
      onerror={onMediaError}
    ></audio>
    {/key}{@render fullWait()}
  {:else if error && !linked}
    <FileUnavailable name={resolved.label} />
  {:else if resolved.kind === "markdown" && expansion.expandable}
    <article class="file-preview-document">
      <div class="file-preview-document-header">
        {@render openLink(resolved.previewHref ?? resolved.href)}
      </div>
      <div class="file-preview-document-body">
        <SkeletonRegion shape="document" loading={text === null} loadingText="Loading preview...">
          {#if text !== null}<MarkdownBlock baseHref={resolved.href} text={text} depth={expansion.nextDepth} visited={expansion.nextVisited} />{/if}
        </SkeletonRegion>
      </div>
    </article>
  {:else if resolved.kind === "markdown"}
    {@render openLink(resolved.previewHref ?? resolved.href)}
  {:else if linked}
    <a href={resolved.href} rel="noopener noreferrer">{linkText || resolved.label}</a>
  {:else if resolved.kind === "download"}
    <a href={resolved.href} download="">Download {resolved.label}</a>
  {:else}
    {@render openLink(resolved.href)}
  {/if}
</div>

<style>
  .failed-media.file-preview-media { cursor:default; }
</style>
