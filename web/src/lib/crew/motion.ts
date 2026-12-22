/** The crew's motion at rest. One clock serves every card: each beat, one figure that you can see
 *  nods once, and the dots of the Managers at work make one small wave. */
import { BEAT_MS, DOT_WAVE, FIRST_BEAT_MS, HELLO, NOD_MS } from "./config";

export type CrewOnStage = { header: HTMLElement; figures: () => HTMLElement[]; dots: () => HTMLElement[] };
const crews = new Set<CrewOnStage>();
let clock: ReturnType<typeof setTimeout> | undefined;

export const crewIsStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function nod(figure: HTMLElement, delay = 0): void {
  figure.animate([{ transform: "none" }, { transform: "translateY(-1.5px) rotate(-3deg)", offset: .35 }, { transform: "rotate(1.5deg)", offset: .7 }, { transform: "none" }],
    { duration: NOD_MS, delay, easing: "ease-in-out" });
}
function waveDots(crew: CrewOnStage): void {
  crew.dots().forEach((dot, index) => dot.animate([{ transform: "none" }, { transform: "translateY(-2px)" }, { transform: "none" }],
    { duration: DOT_WAVE.duration, delay: index * DOT_WAVE.apart, easing: "ease-in-out" }));
}
/** In the part of the list that shows, not only somewhere in the window. */
function onScreen({ header }: CrewOnStage): boolean {
  const box = header.getBoundingClientRect(), list = header.closest("[data-active-work-scroll]")?.getBoundingClientRect();
  return box.bottom > (list?.top ?? 0) && box.top < (list?.bottom ?? innerHeight);
}
function beat(): void {
  clock = setTimeout(beat, BEAT_MS);
  if (document.hidden || crewIsStill()) return;
  const seen = [...crews].filter(onScreen), figures = seen.flatMap((crew) => crew.figures());
  if (figures.length) nod(figures[Math.floor(Math.random() * figures.length)]);
  seen.forEach(waveDots);
}

/** Puts a card's crew on the shared clock. Returns how it leaves. */
export function joinCrewClock(crew: CrewOnStage): () => void {
  crews.add(crew);
  clock ??= setTimeout(beat, FIRST_BEAT_MS);
  return () => {
    crews.delete(crew);
    if (!crews.size) { clearTimeout(clock); clock = undefined; }
  };
}

/** The pointer arrives: one wave through the crew, from the Manager outwards. */
export function greetPointer(crew: CrewOnStage): void {
  if (crewIsStill()) return;
  const figures = crew.figures().sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  figures.forEach((figure, index) => nod(figure, index * Math.min(HELLO.apart, HELLO.inAll / figures.length)));
  waveDots(crew);
}
