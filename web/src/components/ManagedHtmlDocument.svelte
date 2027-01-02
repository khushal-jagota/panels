<script lang="ts">
  import FileUnavailable from "./FileUnavailable.svelte";
  import FileWait from "./FileWait.svelte";
  import { watchFramePage, type FramePage } from "../lib/framePage";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import { hearFileLinks, hearFrame } from "../lib/pageMove/artifactViewer.svelte";
  import { visit } from "../lib/pageMove/visit";

  let { href, label, focusOnOpen = false, active = true, reloadSignal = 0, watchPage = watchFramePage,
    registerArtifactFrame = (frame) => hearFileLinks(frame, visit, visit) }: {
    href: string; label: string; focusOnOpen?: boolean; active?: boolean; reloadSignal?: number;
    /** How the page in a frame reports, where this window cannot read it (the desktop app's
     *  previews). */
    watchPage?: typeof watchFramePage;
    /** What the place around the frame does with it. Without this, a link opens its page. */
    registerArtifactFrame?: RegisterManagedArtifactFrame;
  } = $props();
  let page = $state.raw<FramePage | null>(null);
  let attempt = $state(0);
  const load = $derived(`${href}\n${reloadSignal}\n${attempt}`);

  function artifactFrame(element: HTMLIFrameElement) {
    page = null;
    const stopWatching = watchPage(element, (next) => {
      if (focusOnOpen && !page && next.state === "ready") element.contentWindow?.postMessage("focus-story", "*");
      page = next;
    });
    const stopHearing = hearFrame(element);
    const stopRegistered = registerArtifactFrame(element);
    return { destroy: () => { stopWatching(); stopHearing(); stopRegistered(); } };
  }
</script>

<div class="managed-html-document" data-file-ready={page ? "" : undefined}>
  {#if active}
    <!-- A reload of the frame would reload whatever page the artifact moved to, such as a
         linked image. -->
    {#key load}
      <iframe allow={focusOnOpen ? "focus-without-user-activation *" : undefined} use:artifactFrame class="file-preview-document-frame"
        data-file-preview-html class:unavailable={page !== null && page.state !== "ready"} src={href} title={label}></iframe>
      <FileWait shape="page" name={label} {load} waiting={page === null} fades={false} failed={page?.state === "failed"}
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
