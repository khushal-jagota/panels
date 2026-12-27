<script lang="ts">
  import FileWait from "../FileWait.svelte";
  import { mediaSizeOf, revealWhenLoaded, type MediaSize } from "../../lib/mediaFrame";
  import { chatMediaPreviewHref, readChatMediaPreview } from "../../lib/chatMediaPreview";

  let { href, kind, alt, preview = false, inView, outgoing, hasBackdrop = false, onerror, onDuration, onSize }: {
    href: string;
    kind: "image" | "video";
    alt: string;
    preview?: boolean;
    inView: () => boolean;
    outgoing?: boolean;
    /** This browser's own copy already fills the box, so nothing waits. */
    hasBackdrop?: boolean;
    /** The picture or video did not load. Without it, the box says so here. */
    onerror?: () => void;
    onDuration?: (seconds: number) => void;
    onSize?: (size: MediaSize) => void;
  } = $props();

  let attempt = $state(0);
  let shownHref = $state("");
  let failedHref = $state("");
  function again() {
    failedHref = "";
    shownHref = "";
    rendition = null;
    attempt += 1;
  }

  let rendition = $state<{ href: string; url: string | null } | null>(null);
  const previewHref = $derived(preview ? chatMediaPreviewHref(href) : null);
  const previewResult = $derived(rendition?.href === href ? rendition : null);
  const drawing = $derived(previewHref === null || previewResult ? previewResult?.url ?? href : null);
  const poster = $derived(Boolean(previewResult?.url));

  $effect(() => {
    const current = href;
    const source = previewHref;
    attempt;
    if (!source) return;
    const controller = new AbortController();
    let objectURL: string | undefined;
    void readChatMediaPreview(source, controller.signal, () => inView()).then(result => {
      if (controller.signal.aborted) return;
      if (result) {
        objectURL = URL.createObjectURL(result.blob);
        onDuration?.(result.duration);
      }
      rendition = { href: current, url: objectURL ?? null };
    }).catch(() => {
      if (!controller.signal.aborted) rendition = { href: current, url: null };
    });
    return () => {
      controller.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
      rendition = null;
    };
  });

  const shown = (element: HTMLImageElement | HTMLVideoElement) => {
    shownHref = href;
    const size = element instanceof HTMLImageElement
      ? mediaSizeOf({ width: element.naturalWidth, height: element.naturalHeight })
      : mediaSizeOf({ width: element.videoWidth, height: element.videoHeight });
    if (size) onSize?.(size);
  };
  function failed() {
    if (poster) {
      rendition = { href, url: null };
      onDuration?.(0);
    } else if (onerror) {
      onerror();
    } else {
      failedHref = href;
    }
  }

  function readDuration(video: HTMLVideoElement) {
    const read = () => onDuration?.(video.duration);
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) read();
    video.addEventListener("loadedmetadata", read);
    return { destroy: () => video.removeEventListener("loadedmetadata", read) };
  }
</script>

{#if drawing && failedHref !== href}
  {#key `${drawing}\n${attempt}`}
    {#if kind === "image" || poster}
      <img class={kind === "image" ? "file-preview-image" : "file-preview-video-poster"}
        data-conversation-piece={outgoing !== undefined ? "image" : undefined}
        data-conversation-piece-outgoing={outgoing ? "true" : undefined}
        data-chat-media-preview={poster ? "" : undefined}
        src={drawing} alt={kind === "video" ? "" : alt} decoding="async"
        use:revealWhenLoaded={shown} onerror={failed} />
    {:else}
      <video class="file-preview-video-poster" src={`${drawing}#t=0.1`} preload="metadata"
        muted playsinline tabindex="-1" aria-hidden="true"
        use:revealWhenLoaded={shown} use:readDuration onerror={failed}></video>
    {/if}
  {/key}
{/if}
<FileWait name={alt} load={`${href}\n${attempt}`} waiting={!hasBackdrop && shownHref !== href && failedHref !== href} failed={failedHref === href}
  reason="It was moved or deleted, or the connection was lost." onAgain={again} cover={false} around={kind === "video"} inButton />
