<script lang="ts">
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

  let pending = $state(false);
  let src = $state("");
  let problem = $state("");
  let file = $state.raw<File>();
  let generation = 0;
  let attached = $derived(file ? files.find(item => item.file === file) : undefined);
  function reset() {
    generation++;
    pending = false;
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
    const request = generation;
    pending = true;
    try {
      const result = await previewPicture(host);
      if (request === generation) src = result;
    } catch (error) {
      if (request === generation && !(error instanceof DOMException && error.name === "NotAllowedError")) {
        problem = location.protocol === "panels:" ? "Cannot capture this preview. Try again."
          : "Choose this tab to capture the preview.";
      }
    } finally {
      if (request === generation) pending = false;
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
      generation++;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("point-at-preview", begin);
    };
  });
  function inViewer(element: HTMLElement) {
    host.append(element);
    return { destroy: () => element.remove() };
  }
</script>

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
  .problem { position:absolute; inset:auto 8px 8px; z-index:5; border:none; padding:12px; background:var(--surface-1); color:var(--text); box-shadow:0 2px 10px #0002; }
</style>
