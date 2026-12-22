<script lang="ts">
  /** One figure of a crew: gray at rest, and in its color while the card is lit. The color is drawn
   *  the first time that it is needed. The figure stays gray until then. */
  import { devicePixelRatio } from "svelte/reactivity/window";
  import { appearance } from "../../lib/appearance.svelte";
  import type { CrewPlace } from "../../lib/crew/logic/places";
  import { crewPicture, type CrewInk, type CrewLook } from "../../lib/crew/pictures";

  let { place, look, present, lit }: { place: CrewPlace; look: CrewLook | null; present: boolean; lit: boolean } = $props();
  const { size } = $derived(place);
  // Every value that sets the picture. Another look, theme or screen needs another picture.
  const wanted = $derived(look && { ...look, theme: appearance.theme, size, density: devicePixelRatio.current ?? 1 });
  let gray = $state.raw<string | null>(null);
  let color = $state.raw<{ of: typeof wanted; url: string } | null>(null);
  function drawn(ink: CrewInk, take: (url: string, of: typeof wanted) => void): (() => void) | undefined {
    const of = wanted;
    if (!present || !of) return;
    let current = true;
    crewPicture(of, ink, of.theme, of.size, of.density).then((url) => { if (current) take(url, of); }, () => undefined);
    return () => { current = false; };
  }
  $effect(() => drawn("rest", (url) => { gray = url; }));
  $effect(() => lit ? drawn("lit", (url, of) => { color = { of, url }; }) : undefined);
  const colored = $derived(color !== null && color.of === wanted);
</script>

<span class="figure" class:present={present && gray !== null} style:left={`${place.left}px`} style:bottom={`${place.bottom}px`} style:--figure-size={`${size}px`} style:z-index={place.depth}>
  <span class="body" class:lit={lit && colored} data-crew-figure={present ? "" : undefined}>
    <span class="ink gray" style:background-image={gray && `url(${gray})`}></span>
    <span class="ink color" style:background-image={colored ? `url(${color!.url})` : null}></span>
  </span>
</span>

<style>
  .figure { position:absolute; width:var(--figure-size); height:var(--figure-size); }
  .figure:not(.present) { visibility:hidden; transition:visibility 0s var(--timing-move-duration); }
  .body { display:block; position:relative; width:100%; height:100%; opacity:0; translate:0 70%; transition:opacity var(--timing-state-duration) var(--timing-ease),translate var(--timing-move-duration) var(--timing-ease); }
  .present .body { opacity:1; translate:0 0; }
  .ink { position:absolute; inset:0; background:center/100% 100% no-repeat; transition:opacity var(--timing-move-duration) var(--timing-ease); }
  .color, .lit .gray { opacity:0; }
  .lit .color { opacity:1; }
  @media (prefers-reduced-motion:reduce) { .figure, .body, .ink { transition:none!important; } }
</style>
