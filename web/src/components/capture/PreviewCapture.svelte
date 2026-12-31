<script lang="ts">
  import { isAppProtocol } from "../../../../server/shared/appAddress";
  import { tick } from "svelte";
  import { pictureFile } from "../../lib/capture/picture";
  import { pointShortcut, previewPicture } from "../../lib/capture/preview.svelte";
  import type { PendingAttachment } from "../../lib/conversation/attachmentUploads/contracts";
  import PointSurface from "./PointSurface.svelte";

  let { host, disabled, defer, files, add, remove, focus, dismissMenu }: {
    host: HTMLElement; disabled: boolean; defer: boolean;
    files: readonly PendingAttachment[];
    add: (files: File[], local?: boolean) => void;
    remove: (file: PendingAttachment) => void;
    focus: () => void;
    dismissMenu: () => void;
  } = $props();

  let pending = $state.raw<AbortController>();
  let src = $state("");
  let problem = $state("");
  let file = $state.raw<File>();
  function stopCapture() {
    pending?.abort();
    pending = undefined;
  }
  let attached = $derived(file ? files.find(item => item.file === file) : undefined);
  function reset() {
    stopCapture();
    src = problem = "";
    file = undefined;
  }
  function cancel() {
    if (attached && attached.phase === "local") remove(attached);
    reset();
    focus();
  }
  export async function start() {
    if (disabled || pending || src || !host.isConnected || !host.clientWidth) return;
    dismissMenu();
    reset();
    const request = new AbortController();
    pending = request;
    const timer = window.setTimeout(() => {
      stopCapture();
      problem = "Preview capture took too long. Try again.";
    }, 15_000);
    request.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    try {
      const result = await previewPicture(host, request.signal);
      if (pending === request) src = result;
    } catch (error) {
      if (pending === request && !(error instanceof DOMException && error.name === "NotAllowedError")) {
        problem = isAppProtocol(location.protocol) ? "Cannot capture this preview. Try again."
          : "Choose this tab to capture the preview.";
      }
    } finally {
      clearTimeout(timer);
      if (pending === request) pending = undefined;
    }
  }

  function publish(png: string) {
    if (disabled) return;
    if (attached) remove(attached);
    file = pictureFile(png);
    if (defer) {
      add([file], true);
      focus();
    }
  }
  function attach() {
    if (disabled || !file) return;
    add([file]);
    reset();
    focus();
  }
  // Sending or removing the picture ends this selection. Never remove a sent file.
  $effect(() => {
    if (defer && file && !attached) void tick().then(() => { if (!attached) reset(); });
  });
  $effect(() => {
    const begin = () => { void start(); };
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && (src || pending || problem)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!disabled) cancel();
      } else if (pointShortcut(e) && !disabled && !e.defaultPrevented) {
        e.preventDefault();
        if (!e.repeat) begin();
      }
    }
    window.addEventListener("keydown", key, true);
    window.addEventListener("point-at-preview", begin);
    return () => {
      stopCapture();
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("point-at-preview", begin);
    };
  });
  function inToolbar(element: HTMLElement) {
    // Keep progress outside the area that the browser records.
    host.closest("[data-ticket-artifact]")?.append(element);
    return { destroy: () => element.remove() };
  }
  function inViewer(element: HTMLElement) {
    host.append(element);
    return { destroy: () => element.remove() };
  }
</script>

{#if pending}
  <button type="button" class="waiting" use:inToolbar onclick={cancel}>Capturing preview… Cancel</button>
{/if}
{#if src || problem}
  <div use:inViewer>
    {#if problem}
      <button type="button" class="problem" onclick={cancel}>{problem} ×</button>
    {:else}
      <PointSurface {src} {cancel} locked={disabled} onpicture={publish} resume={defer ? focus : undefined} attach={defer ? undefined : attach} />
    {/if}
  </div>
{/if}
<style>
  .waiting { -webkit-app-region:no-drag; position:absolute; top:4px; left:50%; transform:translateX(-50%); z-index:5; border:0;
    border-radius:12px; padding:6px 12px; white-space:nowrap; background:var(--surface-1); color:var(--text); cursor:pointer; }
  .problem { position:absolute; inset:auto 8px 8px; z-index:5; border:none; padding:12px; background:var(--surface-1); color:var(--text); box-shadow:0 2px 10px #0002; }
</style>
