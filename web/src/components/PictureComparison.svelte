<script lang="ts">
  import type { StripItem } from "../lib/mediaViewer.svelte";
  import type { MediaSize } from "../lib/mediaFrame";
  import PictureTile from "./PictureTile.svelte";

  let { before, after, loads, onopen }: {
    before: StripItem;
    after: StripItem;
    loads: boolean;
    onopen: (side: number, from: HTMLElement) => void;
  } = $props();

  let measured = $state<(MediaSize | null)[]>([null, null]);
  const first = $derived(measured[0] ?? before.size);
  const second = $derived(measured[1] ?? after.size);
  const width = $derived(Math.max(first?.width ?? 0, second?.width ?? 0) || 1000);
  const height = $derived(Math.max(first?.height ?? 0, second?.height ?? 0) || 625);
  let frame = $state<HTMLDivElement>();
  let column = $state(0);
  const scale = $derived(Math.min(1, (column || 350) / width, 520 / height));
  let position = $state(50);
  let start: { id: number; x: number; y: number } | null = null;
  let dragged = false;

  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    dragged = false;
  }

  function move(event: PointerEvent) {
    if (!frame || start?.id !== event.pointerId || !event.buttons) return;
    if (!dragged) {
      const dx = Math.abs(event.clientX - start.x);
      if (dx < 3 || dx < Math.abs(event.clientY - start.y)) return;
      frame.setPointerCapture(event.pointerId);
      dragged = true;
    }
    const rect = frame.getBoundingClientRect();
    position = Math.min(100, Math.max(0, 100 * (event.clientX - rect.left) / rect.width));
  }
</script>

<figure bind:clientWidth={column}>
  <div class="comparison" bind:this={frame} role="group" aria-label="Compare pictures"
    style:width={`${width * scale}px`} style:height={`${height * scale}px`} style:--split={`${position}%`}
    onpointerdown={down} onpointermove={move} onpointerup={() => start = null} onpointercancel={() => start = null}
    ondragstart={event => event.preventDefault()}>
    {#each [before, after] as item, side}
      {@const size = side ? second : first}
      <div class="layer" class:after={side === 1}>
        <div style:width={`${(size?.width ?? width) * scale}px`}>
          <PictureTile {item} {loads} original onScreen={() => loads}
            box={{ width: (size?.width ?? width) * scale, height: (size?.height ?? height) * scale, cut: false }}
            onSize={value => measured[side] = value}
            onOpen={from => onopen(side, from)} />
        </div>
      </div>
      <span class="tag" class:after={side === 1}>{side ? "After" : "Before"}</span>
    {/each}
    <input type="range" min="0" max="100" step="1" aria-label="Before and after divider"
      value={position} oninput={event => position = event.currentTarget.valueAsNumber}
      onkeydown={event => event.stopPropagation()} />
    <div class="divider" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M3 12h18m-5-5 5 5-5 5M8 7l-5 5 5 5"/></svg>
    </div>
  </div>
  {#if first && second && (first.width !== second.width || first.height !== second.height)}
    <figcaption>Before {first.width} × {first.height} · After {second.width} × {second.height}</figcaption>
  {/if}
</figure>

<style>
  figure { margin: 0; width: 100%; }
  .comparison {
    position: relative; max-width: 100%; overflow: hidden; border-radius: 10px;
    touch-action: pan-y pinch-zoom; user-select: none; isolation: isolate;
  }
  .comparison:has(:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .layer { position: absolute; inset: 0; background: var(--cv-well); clip-path: inset(0 calc(100% - var(--split)) 0 0); }
  .layer.after { clip-path: inset(0 0 0 var(--split)); }
  .layer :global(.picture-tile-picture) { border-radius: 0; }
  .layer :global(img) { -webkit-user-drag: none; }
  .tag {
    position: absolute; z-index: 1; top: 9px; left: 9px; padding: 5px 10px; border-radius: 20px;
    color: white; background: rgb(0 0 0 / 72%); font-size: 12px; line-height: 16px; font-weight: 600; pointer-events: none;
  }
  .tag.after { left: auto; right: 9px; }
  input { position: absolute; inset: 0; margin: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; }
  .divider {
    position: absolute; z-index: 2; top: 0; bottom: 0; left: var(--split); transform: translateX(-50%);
    display: grid; place-items: center; width: 38px; cursor: ew-resize; filter: drop-shadow(0 1px 3px #0005);
  }
  .divider::before { content: ""; position: absolute; width: 2px; height: 100%; background: white; }
  svg {
    position: relative; width: 34px; height: 34px; box-sizing: border-box; padding: 7px;
    stroke: #222; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; fill: none; border-radius: 50%; background: white;
  }
  figcaption { margin-top: 6px; color: var(--tone-secondary); font-size: 12.5px; line-height: 17px; }
</style>
