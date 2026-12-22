<script lang="ts">
  import FileUnavailable from "./FileUnavailable.svelte";
  import FileWait from "./FileWait.svelte";
  import { watchFramePage, type FramePage } from "../lib/framePage";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";

  let { href, label, active = true, reloadSignal = 0, reportedPage, registerArtifactFrame }: {
    href: string; label: string; active?: boolean; reloadSignal?: number;
    /** What the frame's own server says about the page, where this window cannot read it (the
     *  desktop app's previews). */
    reportedPage?: FramePage | null;
    registerArtifactFrame?: RegisterManagedArtifactFrame;
  } = $props();
  let watchedPage = $state.raw<FramePage | null>(null);
  let attempt = $state(0);
  const page = $derived(reportedPage === undefined ? watchedPage : reportedPage);

  function artifactFrame(element: HTMLIFrameElement) {
    watchedPage = null;
    const stopWatching = watchFramePage(element, (next) => { watchedPage = next; });
    const stopRegistered = registerArtifactFrame?.(element);
    return { destroy: () => { stopWatching(); stopRegistered?.(); } };
  }
</script>

<div class="managed-html-document" data-file-ready={page ? "" : undefined}>
  {#if active}
    <!-- Refresh draws a new frame at the artifact's own address. A reload of the frame
         would reload whatever page the artifact moved to, such as a linked image. -->
    {#key `${href}\n${reloadSignal}\n${attempt}`}
      <iframe use:artifactFrame class="file-preview-document-frame"
        data-file-preview-html class:unavailable={page !== null && page.state !== "ready"} src={href} title={label}></iframe>
      <FileWait name={label} waiting={page === null} failed={page?.state === "failed"}
        reason={page?.state === "failed" ? page.reason : undefined} onAgain={() => { attempt += 1; }} />
    {/key}
  {/if}
  {#if page?.state === "unavailable"}<div class="unavailable-message"><FileUnavailable name={page.name} /></div>{/if}
</div>
<style>
  .managed-html-document { position: relative; min-height: 0; width: 100%; height: 100%; display: flex; flex-direction: column; }
  iframe.unavailable { visibility: hidden; }
  .unavailable-message { position: absolute; inset: 0; background: var(--surface-1); }
</style>
