<script lang="ts">
  import { untrack } from "svelte";
  import { devicePixelRatio } from "svelte/reactivity/window";
  import { characterTone } from "../../lib/avatars/tone";
  import { appearance } from "../../lib/appearance.svelte";
  import { URGENCY, type Urgency } from "../../lib/crew/drawingLine";
  import type { CrewPlace } from "../../lib/crew/logic/places";
  import { crewPicture, type CrewInk, type CrewLook } from "../../lib/crew/pictures";

  let { place, look, present, awaited, lit, colored = $bindable(false) }: {
    place: CrewPlace; look: CrewLook | null; present: boolean;
    /** The card is lit, so its pictures go before those of every other card. */
    awaited: boolean;
    lit: boolean;
    /** Whether the color is ready for the present look, theme and screen. */
    colored?: boolean;
  } = $props();
  type Wanted = CrewLook & { theme: typeof appearance.theme; size: number; density: number };
  // A figure that does not show stays where it was, so a new sidebar width costs it nothing.
  let shownPlace = $state.raw(untrack(() => place));
  $effect.pre(() => { if (present) shownPlace = place; });
  const { size } = $derived(shownPlace);
  // The figure keeps its old picture until the new one is ready.
  const wanted = $derived<Wanted | null>(look && { ...look, tone: characterTone(), theme: appearance.theme, size, density: devicePixelRatio.current ?? 1 });
  let gray = $state.raw<string | null>(null);
  let color = $state.raw<{ of: Wanted; url: string } | null>(null);
  function drawn(ink: CrewInk, urgency: Urgency, take: (url: string, of: Wanted) => void): (() => void) | undefined {
    const of = wanted;
    if (!present || !of) return;
    let current = true;
    crewPicture(of, ink, of.theme, of.size, of.density, urgency).then((url) => { if (current) take(url, of); }, () => undefined);
    return () => { current = false; };
  }
  $effect(() => drawn("rest", awaited ? URGENCY.now : URGENCY.soon, (url) => { gray = url; }));
  $effect(() => drawn("lit", awaited ? URGENCY.now : URGENCY.ahead, (url, of) => { if (color?.of !== of) color = { of, url }; }));
  $effect.pre(() => { colored = color !== null && color.of === wanted; });
</script>

<span class="figure" class:present={present && gray !== null} style:left={`${shownPlace.left}px`} style:bottom={`${shownPlace.bottom}px`} style:--figure-size={`${size}px`} style:z-index={shownPlace.depth}>
  <span class="body" class:lit={lit && color !== null} data-crew-figure={present ? "" : undefined}>
    <span class="ink gray" style:background-image={gray && `url(${gray})`}></span>
    <span class="ink color" style:background-image={color && `url(${color.url})`}></span>
  </span>
</span>

<style>
  .figure { position:absolute; width:var(--figure-size); height:var(--figure-size); }
  .figure:not(.present) { visibility:hidden; transition:visibility 0s var(--timing-move-duration); }
  .body { display:block; position:relative; width:100%; height:100%; opacity:0; translate:0 70%; transition:opacity var(--timing-state-duration) var(--timing-ease),translate var(--timing-move-duration) var(--timing-ease); }
  .present .body { opacity:1; translate:0 0; }
  /* A picture that is ready at once would otherwise leave nothing to rise from. */
  @starting-style { .present .body { opacity:0; translate:0 70%; } }
  .ink { position:absolute; inset:0; background:center/100% 100% no-repeat; transition:opacity var(--timing-move-duration) var(--timing-ease); }
  .color, .lit .gray { opacity:0; }
  .lit .color { opacity:1; }
  @media (prefers-reduced-motion:reduce) { .figure, .body, .ink { transition:none!important; } }
</style>
