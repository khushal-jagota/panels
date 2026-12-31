<script lang="ts">
  import { onMount } from "svelte";
  import type { CaptureWorker } from "../../../../desktop/src/bridge";
  import { pressesKeys } from "../../lib/capture/keys.svelte";
  import { pictureFile } from "../../lib/capture/picture";
  import { cancelPointing, point, pointing } from "../../lib/capture/pointing.svelte";
  import { sendPicture } from "../../lib/capture/send";
  import { pointingKnown } from "../../lib/capture/offer";
  import PointPanel from "./PointPanel.svelte";

  let { people }: { people: () => CaptureWorker[] } = $props();
  let panel = $state<PointPanel>();

  onMount(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && cancelPointing()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (pressesKeys(event) && !event.defaultPrevented) {
        event.preventDefault();
        if (!event.repeat) void point();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  $effect(() => {
    if (!pointing.problem) return;
    const timer = setTimeout(() => { pointing.problem = ""; }, 4000);
    return () => clearTimeout(timer);
  });
  /** Over every open dialog. The browser gives the focus back when it closes. */
  function modal(dialog: HTMLDialogElement) {
    dialog.showModal();
    return () => dialog.close();
  }
  function finish(png?: string) {
    const target = pointing.picture?.target;
    pointing.picture = null;
    if (png) {
      pointingKnown();
      target?.add(pictureFile(png));
    }
    target?.focus();
  }
  function popover(element: HTMLElement) { element.showPopover(); }
</script>

{#if pointing.picture}
  {@const { src, region, from, target } = pointing.picture}
  {@const staff = people()}
  <dialog class="point-window" aria-label="Point at something" data-point-window {@attach modal} oncancel={event => { event.preventDefault(); void panel?.cancel(); }}>
    <PointPanel bind:this={panel} {src} {region} {from} people={staff}
      send={(person, note, png) => sendPicture({ worker: person, note, png }, people())}
      attach={target && finish} close={() => finish()} />
  </dialog>
{/if}
{#if pointing.problem}<div class="point-problem" role="alert" popover="manual" {@attach popover}>{pointing.problem}</div>{/if}

<style>
  .point-window { position:fixed; inset:0; width:100%; height:100%; max-width:none; max-height:none; margin:0; padding:0; border:0; outline:0; background:transparent; overflow:clip; }
  .point-window::backdrop { background:transparent; }
  .point-problem { position:fixed; inset:52px 0 auto; width:fit-content; max-width:calc(100% - 32px); margin:0 auto; padding:10px 18px; border:0; border-radius:20px; background:var(--surface-rail); color:var(--tone-primary);
    box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); font:var(--type-row)/1.45 var(--font-ui); }
</style>
