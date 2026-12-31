<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { AvatarCharacter } from "../../../../server/managers/logic/avatar";
  import { CREW_EYES, MOST_FIGURES } from "../../lib/crew/config";
  import { crewPlaces, crewSerial, type HeaderPlacement } from "../../lib/crew/logic/places";
  import { applySeatChanges, seatChanges, type SeatChange } from "../../lib/crew/logic/seats";
  import { greetPointer, joinCrewClock, type CrewOnStage } from "../../lib/crew/motion";
  import { CREW_STAGGER } from "../../lib/motion/crewTimings";
  import { reducedMotion } from "../../lib/stage/seams";
  import CrewFigure from "./CrewFigure.svelte";

  let { id, character, colour, tickets, placement, pointed, lit, dots }: {
    id: string; character: AvatarCharacter | undefined; colour: string;
    /** Null until it is known for the first time. */
    tickets: readonly string[] | null;
    placement: HeaderPlacement; pointed: boolean; lit: boolean;
    dots: () => HTMLElement[];
  } = $props();
  let element: HTMLSpanElement;
  let seats = $state.raw<(string | null)[]>(Array(MOST_FIGURES).fill(null));
  let arrived = false;
  let timers: ReturnType<typeof setTimeout>[] = [];
  const serial = $derived(crewSerial(id));
  const count = $derived(seats.findLastIndex((ticket) => ticket !== null) + 1);
  const stage = $derived(crewPlaces(placement, serial, count));
  // A figure that leaves needs its place until it is gone, so the number of places never goes down.
  let drawnPlaces = $state(0);
  $effect.pre(() => { drawnPlaces = Math.max(untrack(() => drawnPlaces), count); });
  const looks = $derived(CREW_EYES.map((_, index) => character ? { character, colour, eyes: CREW_EYES[(index * 5 + serial) % CREW_EYES.length] } : null));

  function seat(next: readonly string[]): void {
    timers.forEach(clearTimeout);
    timers = [];
    const changes = seatChanges(seats, next);
    const take = (some: SeatChange[]) => { seats = applySeatChanges(seats, some); };
    if (!arrived || reducedMotion()) { take(changes); arrived = true; return; }
    const apart = Math.min(CREW_STAGGER.apart, CREW_STAGGER.inAll / Math.max(1, changes.length));
    changes.forEach((change, index) => index ? timers.push(setTimeout(() => take([change]), index * apart)) : take([change]));
  }
  $effect.pre(() => { const next = tickets; if (next) untrack(() => seat(next)); });

  // Once lit, a crew stays lit when a Ticket arrives whose color is not ready.
  let colored = $state<boolean[]>(Array(MOST_FIGURES).fill(false));
  let together = $state(false);
  $effect.pre(() => { together = lit && (untrack(() => together) || seats.every((ticket, index) => ticket === null || colored[index])); });

  const onStage: CrewOnStage = {
    get header() { return element; },
    figures: () => [...element.querySelectorAll<HTMLElement>("[data-crew-figure]")],
    dots: () => dots(),
  };
  onMount(() => {
    const leave = joinCrewClock(onStage);
    return () => { leave(); timers.forEach(clearTimeout); };
  });
  $effect(() => { if (pointed) untrack(() => greetPointer(onStage)); });
</script>

<span bind:this={element} class="crew" aria-hidden="true" style:clip-path={stage.clip ? `inset(0 0 ${stage.clip}px 0)` : undefined}>
  {#each stage.places.slice(0, drawnPlaces) as place, index (index)}
    <CrewFigure {place} awaited={lit} lit={together} bind:colored={colored[index]} present={seats[index] !== null} look={looks[index % CREW_EYES.length]} />
  {/each}
</span>

<style>
  .crew { position:absolute; inset:0; pointer-events:none; }
</style>
