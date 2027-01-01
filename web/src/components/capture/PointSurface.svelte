<script lang="ts">
  import { onMount, tick } from "svelte";
  import { adjust, between, detector, grip, holds, renderPicture, type Box, type Point } from "../../lib/capture/picture";
  import { move as fly } from "../../lib/motion/engine";
  import Button from "../Button.svelte";

  let { src, region, from, outside = false, locked = false, ready, onpicture, resume, cancel, attach }: {
    src: string;
    /** An open preview in the picture. A mark on it sends the preview alone. */
    region?: Box;
    /** Where the real window stands. The picture moves from there to its place, and back. */
    from?: Box;
    outside?: boolean;
    locked?: boolean;
    /** Called when the first frame is drawn, and awaited before anything moves. */
    ready?: () => Promise<unknown> | void;
    onpicture: (png: Promise<string>) => void;
    resume?: () => void;
    cancel: () => void;
    attach?: () => void;
  } = $props();

  let stage = $state<HTMLElement>()!;
  let picture = $state<HTMLElement>()!;
  let image = $state<HTMLImageElement>()!;
  let attachButton = $state<HTMLElement>();
  let room = $state({ w: 0, h: 0 });
  let natural = $state({ w: 0, h: 0 });
  let draft = $state<Box>();
  let selection = $state<Box>();
  let crop = $state(false);
  let thumbnail = $state("");
  let error = $state("");
  let inspect = $state(false);
  let leaving = $state(false);
  let drag = $state<{ id: number; anchor: Point; handle: ReturnType<typeof grip> }>();
  let search: ReturnType<typeof detector> | undefined;
  let revision = 0;
  let gesture = 0;
  const outline = $derived(draft ?? selection);
  // Never larger than the window itself.
  const scale = $derived(natural.w ? Math.min(room.w / natural.w, (room.h - 8) / natural.h, from ? from.w / natural.w : 1 / devicePixelRatio) : 0);
  const width = $derived(Math.max(1, Math.floor(natural.w * scale))), height = $derived(Math.max(1, Math.floor(natural.h * scale)));
  const wholePreview = $derived(!!region && !!selection && holds(region, selection, 4 * natural.w / width));

  /** From the place of the real window to the place of the picture. */
  function away() {
    const rect = picture.getBoundingClientRect();
    return { x: from!.x - rect.x, y: from!.y - rect.y, scale: from!.w / rect.width };
  }
  onMount(() => {
    const measure = () => { room = { w: stage.clientWidth, h: stage.clientHeight }; void begin(); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  });
  function loaded() {
    natural = { w: image.naturalWidth, h: image.naturalHeight };
    void begin();
  }
  let begun = false;
  /** The picture can load before the dialog around it is open and has a size. */
  async function begin() {
    if (begun || !natural.w || !room.w) return;
    begun = true;
    await tick();
    const start = from && away();
    if (start) fly(picture, start, "move", { from: start });
    // Let Chromium paint the frozen window before the native panel becomes visible.
    if (outside) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await ready?.();
    requestAnimationFrame(() => { if (!leaving) search ??= detector(image); });
    if (start) fly(picture, { x: 0, y: 0, scale: 1 }, "move");
  }
  /** The picture goes back to the real window. */
  export async function leave(): Promise<void> {
    inspect = false;
    leaving = true;
    revision++;
    draft = selection = undefined;
    if (from && natural.w) await fly(picture, away(), "move").finished;
  }
  /** Escape first closes the large view. */
  export function closeInspection(): boolean {
    if (!inspect) return false;
    toggleInspection();
    return true;
  }
  function toggleInspection() {
    inspect = !inspect;
    if (!inspect) (attachButton ? () => attachButton?.focus() : resume)?.();
  }
  function point(event: PointerEvent): Point {
    const rect = image.getBoundingClientRect();
    return { x: (event.clientX - rect.x)*image.naturalWidth/rect.width,
      y: (event.clientY - rect.y)*image.naturalHeight/rect.height };
  }
  function handleAt(p: Point) {
    return grip(selection, p, 8 * image.naturalWidth / image.clientWidth);
  }
  function down(event: PointerEvent) {
    if (locked || leaving || drag || event.button !== 0 || !natural.w) return;
    image.setPointerCapture(event.pointerId);
    const anchor = point(event);
    gesture++;
    drag = { id: event.pointerId, anchor, handle: handleAt(anchor) };
    move(event);
  }
  function move(event: PointerEvent) {
    if (locked || leaving || (drag && drag.id !== event.pointerId)) return;
    const p = point(event), handle = drag?.handle ?? handleAt(p);
    image.style.cursor = handle === "new" ? "crosshair" : handle === "move" ? "move" : handle.cursor;
    if (!drag) return;
    const a = drag.anchor;
    if (selection && handle !== "new") {
      draft = adjust(selection, handle, a, p, natural.w, natural.h);
    } else if (draft || Math.hypot(a.x-p.x, a.y-p.y)*image.clientWidth/image.naturalWidth >= 4) {
      draft = between(a, p, natural.w, natural.h);
    }
  }
  function publish() {
    if (!selection || locked) return;
    const current = ++revision;
    const pending = renderPicture(image, selection, crop, wholePreview ? region : undefined);
    thumbnail = error = "";
    onpicture(pending);
    void pending.then(png => {
      if (current === revision) thumbnail = png;
    }, () => {
      if (current === revision) error = "Cannot prepare the picture. Try another mark.";
    });
    if (attach) void tick().then(() => attachButton?.focus());
  }
  async function up(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    move(event);
    const { anchor, handle } = drag;
    const box = draft;
    drag = draft = undefined;
    if (box) selection = box;
    else if (handle === "new") {
      const current = gesture;
      const suggest = await (search ??= detector(image));
      if (current !== gesture || drag || leaving || locked) return;
      selection = suggest(anchor);
    }
    publish();
  }
  function scope(value: boolean) {
    if (crop === value) return;
    inspect = false;
    crop = value;
    publish();
  }
</script>

<div class="stage" class:outside bind:this={stage}>
  <div class="picture" class:hidden={inspect} bind:this={picture} style:width={width + "px"} style:height={height + "px"}>
    <div class="clip">
      <img bind:this={image} {src} alt="Frozen view. Click a detail or drag around an area." draggable="false"
        onload={loaded} onerror={() => { error = "Cannot open the picture."; void ready?.(); }}
        onpointerdown={down} onpointermove={move} onpointerup={up}
        onpointercancel={() => { drag = draft = undefined; }} />
      {#if crop && outline}
        <div class="shade" style:left={outline.x * scale + "px"} style:top={outline.y * scale + "px"}
          style:width={outline.w * scale + "px"} style:height={outline.h * scale + "px"}></div>
      {/if}
    </div>
    {#if outline}
      <div class="mark" style:left={outline.x * scale + "px"} style:top={outline.y * scale + "px"}
        style:width={outline.w * scale + "px"} style:height={outline.h * scale + "px"}>
        {#if !drag}<i></i><i></i><i></i><i></i>{/if}
      </div>
    {/if}
  </div>
  {#if inspect}
    <button type="button" class="inspect" onclick={toggleInspection} title="Back to selection">
      <img src={thumbnail} alt="What goes out" />
    </button>
  {/if}
</div>
<div class="tools" class:gone={leaving}>
  {#if selection && !error}
    <button class="peek" type="button" disabled={!thumbnail} aria-label="See what goes out" title="See what goes out" aria-pressed={inspect} onclick={toggleInspection}>
      {#if thumbnail}<img alt="" src={thumbnail} />{:else}…{/if}
    </button>
    <div class="scope">
      <button type="button" disabled={locked} aria-pressed={!crop} onclick={() => scope(false)}>Whole {wholePreview ? "preview" : "window"}</button>
      <button type="button" disabled={locked} aria-pressed={crop} onclick={() => scope(true)}>Selection only</button>
    </div>
    {#if attach}<span bind:this={() => attachButton, element => { attachButton = element?.querySelector("button") ?? undefined; }}><Button variant="primary" onclick={attach}>Attach</Button></span>{/if}
  {:else}
    <span role="status">{error || "Click a detail or drag around an area"}</span>
  {/if}
  <button class="cancel" type="button" disabled={locked} onclick={cancel} aria-label="Cancel" title="Cancel (Esc)">×</button>
</div>

<style>
  .stage { position:relative; flex:1; min-height:0; display:grid; place-items:center; }
  .picture { position:relative; transform-origin:0 0; border-radius:8px; box-shadow:0 6px 26px #0004; }
  .picture.hidden { visibility:hidden; }
  .clip { position:relative; width:100%; height:100%; overflow:clip; border-radius:8px; }
  /* A Mac window is rounder, and the picture has black corners behind its own. */
  .outside .picture, .outside .clip { border-radius:16px; }
  .clip img { display:block; width:100%; height:100%; touch-action:none; user-select:none; cursor:crosshair; }
  .mark { pointer-events:none; position:absolute; border-radius:5px; outline:2.5px solid #2059e9; box-shadow:0 0 0 4px #fff; }
  .shade { pointer-events:none; position:absolute; box-shadow:0 0 0 100vmax #07132299; }
  i { position:absolute; width:8px; height:8px; border-radius:50%; border:1px solid #fff; background:#2059e9; }
  i:nth-child(odd) { left:-5px } i:nth-child(even) { right:-5px }
  i:nth-child(-n+2) { top:-5px } i:nth-child(n+3) { bottom:-5px }
  .tools { flex:none; display:flex; justify-content:center; align-items:center; flex-wrap:wrap; gap:6px; min-height:56px; font-weight:500; font-size:var(--type-body);
    animation:point-in var(--timing-state-duration) calc(var(--timing-move-duration) * .7) var(--timing-ease) backwards; }
  .tools.gone { visibility:hidden; }
  .scope { display:flex; border-radius:12px; padding:3px; background:color-mix(in srgb, currentColor 8%, transparent); }
  .tools button:not(:global(.button)) { font:500 13px/1.35 var(--font-ui); white-space:nowrap; border:0; border-radius:9px; background:transparent; color:inherit; padding:7px 10px; cursor:pointer; }
  .scope button[aria-pressed=true]:not(:global(.button)) { background:var(--surface-1); box-shadow:0 1px 5px #0002; }
  .tools button.peek:not(:global(.button)) { width:60px; height:44px; padding:2px; cursor:zoom-in; }
  .peek img { display:block; width:56px; height:40px; object-fit:contain; }
  .tools button.cancel:not(:global(.button)) { width:34px; padding:7px 0; font-size:21px; line-height:18px; }
  button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); }
  .inspect { position:absolute; inset:0; z-index:2; display:grid; grid-template:minmax(0,1fr) / minmax(0,1fr); place-items:center; padding:0; border:0; background:none; cursor:zoom-out; }
  .inspect img { max-width:100%; max-height:100%; border-radius:8px; }
  @keyframes point-in { from { opacity:0; } }
  @media (prefers-reduced-motion:reduce) { .tools { animation:none; } }
</style>
