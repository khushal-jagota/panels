<script lang="ts">
  import { onMount } from "svelte";
  import type { CaptureReceipt, CaptureWorker } from "../../../../desktop/src/bridge";
  import type { Box } from "../../lib/capture/picture";
  import { blend, move } from "../../lib/motion/engine";
  import PointMessage from "./PointMessage.svelte";
  import PointSurface from "./PointSurface.svelte";

  let { src, region, from, people = [], outside = false, ready, send, attach, close }: {
    src: string;
    region?: Box;
    from?: Box;
    people?: readonly CaptureWorker[];
    /** The panel stands over another app, whose window stays visible around the picture until the ground covers it. */
    outside?: boolean;
    ready?: () => Promise<unknown> | void;
    send?: (person: CaptureWorker, note: string, png: string) => Promise<CaptureReceipt>;
    /** With this, the picture goes to the message box that asked for it. */
    attach?: (png: string) => void;
    close: () => void;
  } = $props();

  let root = $state<HTMLElement>()!;
  let ground = $state<HTMLElement>()!;
  let surface = $state<PointSurface>();
  let message = $state<PointMessage>();
  let png = $state<Promise<string>>();
  let person = $state.raw<CaptureWorker>();
  let note = $state("");
  let busy = $state(false);
  let receipt = $state("");
  let error = $state("");
  let leaving = false;
  $effect.pre(() => { person ??= people.find(p => p.current) ?? people[0]; });

  function review(result: Promise<string>) {
    png = result;
    error = "";
    void result.catch(() => { if (png === result) png = undefined; });
    message?.focus();
  }
  async function add() {
    if (!png || !attach || busy) return;
    busy = true;
    try { attach(await png); }
    catch { error = "Cannot attach this picture."; }
    finally { busy = false; }
  }
  async function deliver() {
    if (busy || receipt || leaving || !person || !png || !send) return;
    busy = true;
    error = "";
    const { title } = person;
    const unsure = "Send unconfirmed. Check " + title + " before sending again.";
    try {
      const image = await png.catch(() => null);
      if (!image) return;
      const result = await send(person, note.trim(), image);
      if (result.status === "error") { error = result.reason; return; }
      receipt = result.status === "sent" ? "Sent to " + title : result.status === "queued" ? "Queued for " + title : unsure;
      if (result.status !== "check") setTimeout(async () => {
        await move(root, { opacity: 0 }, "state").finished;
        close();
      }, 1500);
    } catch { receipt = unsure; }
    finally { busy = false; }
  }
  export async function cancel(): Promise<void> {
    if (busy || leaving) return;
    if (receipt) return close();
    if (surface?.closeInspection()) return;
    leaving = true;
    if (outside) blend(ground, [{ opacity: 1 }, { opacity: 0 }], "move");
    await surface?.leave();
    close();
  }
  // The keys go to the panel, not to its first button.
  onMount(() => root.focus({ preventScroll: true }));
  function key(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    void cancel();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="point" class:outside bind:this={root} role="group" aria-label="Point at something" tabindex="-1" onkeydown={key} data-point-panel>
  <div class="ground" bind:this={ground}></div>
  {#if receipt}
    <button class="receipt" type="button" data-composer onclick={() => void cancel()}><span role="status">{receipt}</span></button>
  {:else}
    {#if outside && from}
      <!-- The real window must not show beside its own picture. -->
      <div class="patch" style:left={from.x + "px"} style:top={from.y + "px"} style:width={from.w + "px"} style:height={from.h + "px"}></div>
    {/if}
    <PointSurface bind:this={surface} {src} {region} {from} {outside} {ready} locked={busy} onpicture={review} resume={() => message?.focus()}
      cancel={() => void cancel()} attach={attach && add} />
    {#if error}<p role="alert">{error}</p>{/if}
    {#if !attach}
      <div class="slot">
        {#if png}<PointMessage bind:this={message} {people} bind:person bind:note {busy} send={() => void deliver()} />{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .point { --ground:color-mix(in srgb, var(--surface-1) 92%, #456391); position:absolute; inset:0; box-sizing:border-box; display:flex; flex-direction:column; padding:16px 20px; color:var(--tone-primary); font-family:var(--font-ui); outline:0; -webkit-app-region:no-drag; }
  .point.outside { padding:20px; }
  .ground, .patch { position:absolute; z-index:-1; background:var(--ground); }
  .ground { inset:0; }
  .outside .ground { animation:ground-in var(--timing-state-duration) var(--timing-ease); }
  .patch { border-radius:11px; }
  @keyframes ground-in { from { opacity:0; } }
  /* The room for the card is there from the start, so the picture keeps its size. */
  .slot { flex:none; height:112px; display:flex; justify-content:center; align-items:flex-end; }
  .slot:has(:global([role="listbox"])) { height:calc(120px + min(240px, 30vh)); }
  .receipt { margin:auto; max-width:min(560px, 100%); padding:20px 26px; border-radius:18px; border:1px solid var(--cv-surface-edge); background:var(--cv-surface); box-shadow:var(--shadow-float);
    color:var(--tone-strong); font:600 16px/1.4 var(--font-ui); overflow-wrap:anywhere; cursor:pointer; animation:ground-in var(--timing-state-duration) var(--timing-ease); }
  p { margin:0 0 8px; text-align:center; font-size:var(--type-row); }
  @media (prefers-reduced-motion:reduce) { .ground, .receipt { animation:none; } }
</style>
