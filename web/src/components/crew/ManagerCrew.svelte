<script lang="ts">
  /** The crew of one large Manager card: a small copy of the Manager's character for each Ticket
   *  that works. It is background, so screen readers get the number from the card's own words. */
  import { onMount, untrack } from "svelte";
  import type { AvatarCharacter } from "../../../../server/managers/logic/avatar";
  import { CREW_EYES, MOST_FIGURES, STAGGER } from "../../lib/crew/config";
  import { crewPlaces, crewSerial, type HeaderPlacement } from "../../lib/crew/logic/places";
  import { applySeatChanges, seatChanges, type SeatChange } from "../../lib/crew/logic/seats";
  import { greetPointer, joinCrewClock, type CrewOnStage } from "../../lib/crew/motion";
  import { reducedMotion } from "../../lib/stage/seams";
  import CrewFigure from "./CrewFigure.svelte";

  let { id, character, colour, tickets, placement, pointed, lit, dots }: {
    id: string; character: AvatarCharacter | undefined; colour: string;
    /** The Tickets that work. Null until that is known for the first time. */
    tickets: readonly string[] | null;
    placement: HeaderPlacement; pointed: boolean; lit: boolean;
    /** The dots of the Manager's own work, while they show. They keep time with the crew. */
    dots: () => HTMLElement[];
  } = $props();
  let element: HTMLSpanElement;
  let seats = $state.raw<(string | null)[]>(Array(MOST_FIGURES).fill(null));
  let arrived = false;
  let timers: ReturnType<typeof setTimeout>[] = [];
  const serial = $derived(crewSerial(id));
  const stage = $derived(crewPlaces(placement, serial));
  /** The eyes go round, so one look serves each sixth place. */
  const looks = $derived(CREW_EYES.map((_, index) => character ? { character, colour, eyes: CREW_EYES[(index * 5 + serial) % CREW_EYES.length] } : null));

  function seat(next: readonly string[]): void {
    timers.forEach(clearTimeout);
    timers = [];
    const changes = seatChanges(seats, next);
    const take = (some: SeatChange[]) => { seats = applySeatChanges(seats, some); };
    // The first crew is there with its card. Later changes come one after another.
    if (!arrived || reducedMotion()) { take(changes); arrived = true; return; }
    const apart = Math.min(STAGGER.apart, STAGGER.inAll / Math.max(1, changes.length));
    changes.forEach((change, index) => index ? timers.push(setTimeout(() => take([change]), index * apart)) : take([change]));
  }
  $effect.pre(() => { const next = tickets; if (next) untrack(() => seat(next)); });

  // The whole crew lights up together, when the last color is ready. It then stays lit with its card:
  // a Ticket that arrives later takes its own color, and the others do not go back to gray.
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
  {#each stage.places as place, index (index)}
    <CrewFigure {place} awaited={lit} lit={together} bind:colored={colored[index]} present={seats[index] !== null} look={looks[index % CREW_EYES.length]} />
  {/each}
</span>

<style>
  .crew { position:absolute; inset:0; pointer-events:none; }
</style>
