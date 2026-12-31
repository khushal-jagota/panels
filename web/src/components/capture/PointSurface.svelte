<script lang="ts">
  import { between, detector, renderPicture, type Box, type Point } from "../../lib/capture/picture";

  let { src, outside = false, locked = false, onpicture, resume, cancel, attach }: {
    src: string;
    outside?: boolean;
    locked?: boolean;
    onpicture: (png: string) => void;
    resume?: () => void;
    cancel: () => void;
    attach?: () => void;
  } = $props();

  let image = $state<HTMLImageElement>()!;
  let width = $state(0), height = $state(0);
  let hover = $state<Box>();
  let selection = $state<Box>();
  let crop = $state(false);
  let thumbnail = $state("");
  let error = $state("");
  let inspect = $state(false);
  let drag = $state<{ id: number; anchor: Point; resize: boolean }>();
  let suggest: Awaited<ReturnType<typeof detector>> | undefined;
  async function search() {
    suggest = undefined;
    const shown = src, found = await detector(image);
    if (src === shown) suggest = found;
  }
  const outline = $derived(hover ?? selection);
  function toggleInspection() {
    inspect = !inspect;
    if (!inspect) resume?.();
  }
  function point(event: PointerEvent): Point {
    const rect = image.getBoundingClientRect();
    return { x: (event.clientX - rect.x)*image.naturalWidth/rect.width,
      y: (event.clientY - rect.y)*image.naturalHeight/rect.height };
  }
  function corner(p: Point) {
    if (!selection) return;
    const { x, y, w, h } = selection;
    const radius = 9*image.naturalWidth/image.clientWidth;
    for (const dx of [0, w]) for (const dy of [0, h]) {
      if (Math.hypot(p.x-x-dx, p.y-y-dy) <= radius) return { x: x+w-dx, y: y+h-dy };
    }
  }
  function down(event: PointerEvent) {
    if (locked || drag || event.button !== 0 || !suggest) return;
    image.setPointerCapture(event.pointerId);
    const p = point(event), opposite = corner(p);
    drag = { id: event.pointerId, anchor: opposite ?? p, resize: !!opposite };
    move(event);
  }
  function move(event: PointerEvent) {
    if (locked || !suggest || (drag && drag.id !== event.pointerId)) return;
    const p = point(event);
    image.style.cursor = corner(p) ? "move" : "crosshair";
    if (!drag) {
      hover = selection ? undefined : suggest(p);
      return;
    }
    const a = drag.anchor;
    hover = drag.resize || Math.hypot(a.x-p.x, a.y-p.y)*image.clientWidth/image.naturalWidth >= 4
      ? between(a, p, image.naturalWidth, image.naturalHeight) : suggest(a);
  }
  function publish() {
    if (!selection || locked) return;
    thumbnail = renderPicture(image, selection, crop);
    onpicture(thumbnail);
  }
  function up(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    move(event);
    selection = hover;
    drag = hover = undefined;
    publish();
  }
  function scope(value: boolean) {
    crop = value;
    publish();
  }
</script>

<div class="surface" class:outside>
  <div class="stage">
    <img bind:this={image} bind:clientWidth={width} bind:clientHeight={height} {src} alt="Frozen view. Click a detail or drag around an area." draggable="false"
      onload={() => void search()} onerror={() => error = "Cannot open the picture."}
      onpointerdown={down} onpointermove={move} onpointerup={up}
      onpointerleave={() => { if (!drag) hover = undefined; }}
      onpointercancel={() => { drag = hover = undefined; }} />
    {#if outline}
      <div class="mark" class:chosen={selection && !drag}
        style:left={"calc(50% + " + (outline.x / image.naturalWidth - .5)*width + "px)"}
        style:top={"calc(50% + " + (outline.y / image.naturalHeight - .5)*height + "px)"}
        style:width={outline.w * width / image.naturalWidth + "px"}
        style:height={outline.h * height / image.naturalHeight + "px"}>
        {#if selection}<i></i><i></i><i></i><i></i>{/if}
      </div>
    {/if}
    {#if inspect}
      <button type="button" class="inspect" onclick={toggleInspection} title="Back to selection">
        <img src={thumbnail} alt="Exact attachment" />
      </button>
    {/if}
  </div>
  <div class="capture-tools">
    {#if thumbnail}
      <button class="peek" type="button" aria-label="Inspect attachment" aria-pressed={inspect} onclick={toggleInspection}>
        <img class="result" alt="What goes out" src={thumbnail} />
      </button>
      <div class="scope">
        <button type="button" disabled={locked} aria-pressed={!crop} onclick={() => scope(false)}>Whole {outside ? "window" : "preview"}</button>
        <button type="button" disabled={locked} aria-pressed={crop} onclick={() => scope(true)}>Selection only</button>
      </div>
      {#if attach}<button type="button" onclick={attach}>Attach</button>{/if}
    {:else}
      <span role="status">{error || "Click a detail or drag around an area"}</span>
    {/if}
    <button class="cancel" type="button" disabled={locked} onclick={cancel} aria-label="Cancel capture" title="Cancel (Esc)">×</button>
  </div>
</div>

<style>
  .surface { position:absolute; inset:0; z-index:5; display:flex; flex-direction:column; background:var(--surface-1,#fafafa); color:var(--text,#222); font: 500 14px/1.35 system-ui; }
  .surface.outside { position:relative; flex:1; min-height:0; background:transparent; }
  .stage { min-height:0; position:relative; flex:1; display:grid; grid-template:minmax(0,1fr) / minmax(0,1fr); place-items:center; overflow:hidden; }
  .stage img { max-height:100%; max-width:100%; touch-action:none; user-select:none; cursor:crosshair; }
  .outside .stage img { box-shadow:0 6px 26px #0002; border-radius:6px; }
  .mark { pointer-events:none; position:absolute; border-radius:5px; outline:2.5px solid #2059e9; box-shadow:0 0 0 4px white, 0 0 0 100vmax #16233833; }
  .mark.chosen { box-shadow:0 0 0 4px white; }
  i { position:absolute; width:8px; height:8px; border-radius:50%; border:1px solid white; background:#2059e9; }
  i:nth-child(odd) { left:-5px } i:nth-child(even) { right:-5px }
  i:nth-child(-n+2) { top:-5px } i:nth-child(n+3) { bottom:-5px }
  .capture-tools,.scope { display:flex; justify-content:center; align-items:center; gap:6px; }
  .capture-tools { min-height:50px; padding:6px; flex-wrap:wrap; }
  .scope { gap:0; border-radius:12px; padding:3px; background:color-mix(in srgb,currentColor 8%,transparent); }
  button { font:inherit; font-size:13px; white-space:nowrap; border:0; border-radius:9px; background:transparent; color:inherit; padding:7px 10px; cursor:pointer; }
  button[aria-pressed=true] { background:var(--surface-1,white); box-shadow:0 1px 5px #0002; }
  .inspect { position:absolute; inset:0; background:var(--surface-1,white); cursor:zoom-out; }
  .stage .inspect img { cursor:zoom-out; }
  .peek { padding:2px; cursor:zoom-in; }
  .result { display:block; width:56px; height:40px; object-fit:contain; }
  .cancel { font-size:21px; line-height:18px; }
</style>
