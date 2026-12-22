<script lang="ts">
  /** One figure of a crew. It holds two pictures: gray at rest, and its color when the card is lit. */
  import { devicePixelRatio } from "svelte/reactivity/window";
  import { appearance } from "../../lib/appearance.svelte";
  import type { CrewPlace } from "../../lib/crew/logic/places";
  import { crewPicture, type CrewLook } from "../../lib/crew/pictures";

  let { place, look, present }: { place: CrewPlace; look: CrewLook | null; present: boolean } = $props();
  let pictures = $state.raw<{ rest: string; lit: string } | null>(null);
  // Drawn when the figure first stands here, and again for a new look, theme or screen.
  $effect(() => {
    if (!present || !look) return;
    const { theme } = appearance, density = devicePixelRatio.current ?? 1;
    let current = true;
    Promise.all([crewPicture(look, "rest", theme, place.size, density), crewPicture(look, "lit", theme, place.size, density)])
      .then(([rest, lit]) => { if (current) pictures = { rest, lit }; }, () => undefined);
    return () => { current = false; };
  });
</script>

<span class="figure" class:present={present && pictures !== null} style:left={`${place.left}px`} style:bottom={`${place.bottom}px`} style:--figure-size={`${place.size}px`} style:z-index={place.depth}>
  <span class="body" data-crew-figure={present ? "" : undefined}>
    <span class="ink rest" style:background-image={pictures && `url(${pictures.rest})`}></span>
    <span class="ink lit" style:background-image={pictures && `url(${pictures.lit})`}></span>
  </span>
</span>

<style>
  .figure { position:absolute; width:var(--figure-size); height:var(--figure-size); }
  .figure:not(.present) { visibility:hidden; transition:visibility 0s var(--timing-move-duration); }
  .body { display:block; position:relative; width:100%; height:100%; opacity:0; translate:0 70%; transition:opacity var(--timing-state-duration) var(--timing-ease),translate var(--timing-move-duration) var(--timing-ease); }
  .present .body { opacity:1; translate:0 0; }
  .ink { position:absolute; inset:0; background:center/100% 100% no-repeat; transition:opacity var(--timing-move-duration) var(--timing-ease); }
  .ink.lit, :global([data-crew-lit]) .ink.rest { opacity:0; }
  :global([data-crew-lit]) .ink.lit { opacity:1; }
  @media (prefers-reduced-motion:reduce) { .figure, .body, .ink { transition:none!important; } }
</style>
