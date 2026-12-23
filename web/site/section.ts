import { animate, calm, face, load_characters, paint_characters, picture } from "./characters";
import { EXAMPLES, type Example, type ExampleWorker } from "./examples";
import { html } from "./html";

const TOUR_STEP_MS = 3800, FIRST_LOCKER_MS = 1300, LOCKER_CLOSE_MS = 520;
/** The doors on `lockers.webp`, in its pixels: 1536 by 1024, at half size. */
const DOOR_X = [256, 379, 502, 625], DOOR_Y = [63, 255], DOOR_WIDTH = 112, DOOR_HEIGHT = 181;

const section = document.querySelector<HTMLElement>(".pks")!, stage = section.querySelector<HTMLElement>(".scn")!;
const shown_workers = (example: Example) => example.workers.slice(0, 4);
const name_and_job = (worker: ExampleWorker) => html`<b>${worker.name}</b><small>${worker.does}</small>`;
const by_id = (id: string) => EXAMPLES.find((example) => example.id === id)!;
let chosen = false, in_view = false;

function locker(example: Example, index: number) {
  const x = DOOR_X[index % 4]!, y = DOOR_Y[index >> 2]!, { id, title, line } = example;
  const skin = `background-size:${76800 / DOOR_WIDTH}% ${51200 / DOOR_HEIGHT}%;background-position:${x / (768 - DOOR_WIDTH) * 100}% ${y / (512 - DOOR_HEIGHT) * 100}%`;
  return html`<div class="lk" data-avatar-gaze style="left:${x / 7.68}%;top:${y / 5.12}%"><div class="in" style="background-image:url(./pictures/inside-${id}.webp)"><ul class="crew" id="crew-${id}">${shown_workers(example).map((worker) => html`<li>${name_and_job(worker)}</li>`)}</ul></div>
  <div class="door"><div class="front"><i style="${skin}"></i>${picture(example, 130)}<span class="lab"><b>${title}</b><span>${line}</span></span></div><div class="edge"></div><div class="rear"><i style="${skin}"></i>${picture(example, 110, 1, "photo")}</div></div>
  <button class="hit" data-door="${id}" aria-expanded="false" aria-controls="crew-${id}" aria-label="${title}. ${line}"></button></div>`;
}
function press_door(id: string): void {
  for (const element of stage.querySelectorAll<HTMLElement>(".lk")) {
    const button = element.querySelector<HTMLElement>(".hit")!, was_open = element.hasAttribute("data-open");
    const open = button.dataset.door === id && !was_open;
    element.toggleAttribute("data-open", open);
    button.setAttribute("aria-expanded", String(open));
    if (open) element.removeAttribute("data-shutting");
    else if (was_open) {
      element.setAttribute("data-shutting", "");
      setTimeout(() => element.removeAttribute("data-shutting"), LOCKER_CLOSE_MS);
    }
  }
}
function show_lockers(): void {
  stage.innerHTML = html`<div class="locks">${EXAMPLES.map(locker)}</div>`.text;
  stage.addEventListener("click", (event) => {
    const door = (event.target as Element).closest<HTMLElement>("[data-door]");
    if (!door) return;
    chosen = true;
    press_door(door.dataset.door!);
  });
  when_seen(() => {
    if (!calm.matches) setTimeout(() => { if (!chosen) press_door("marketing"); }, FIRST_LOCKER_MS);
  });
}

const on_screen = (example: Example) => {
  const column = EXAMPLES.indexOf(example);
  return html`${picture(example, 260, 2)}<h3>${example.title}</h3><p>${example.line}</p><div class="tvc">${shown_workers(example).map((worker, row) =>
    html`<span><i style="background-position:${column / 7 * 100}% ${row / 3 * 100}%"></i><span>${name_and_job(worker)}</span></span>`)}</div>`;
};
function show_screen(): void {
  let current = EXAMPLES[0]!;
  stage.innerHTML = html`<div class="tv"><div class="tv-l">${EXAMPLES.map((example) =>
    html`<button data-tv="${example.id}" aria-pressed="${example === current}"><span class="fc" style="background:var(--${example.colour}-deep)">${face(example, 46)}</span>${example.title}</button>`)}</div><div class="tv-r">${on_screen(current)}</div></div>`.text;
  const screen = stage.querySelector<HTMLElement>(".tv")!, right = stage.querySelector<HTMLElement>(".tv-r")!;
  const show = (example: Example) => {
    current = example;
    for (const button of stage.querySelectorAll<HTMLElement>("[data-tv]"))
      button.setAttribute("aria-pressed", String(button.dataset.tv === example.id));
    right.innerHTML = on_screen(example).text;
    paint_characters();
    [...right.children].forEach((part, index) => animate(part,
      [{ opacity: 0, transform: index ? "translateY(8px)" : "none" }, { opacity: 1, transform: "none" }],
      320, { delay: index * 35, fill: "backwards" }));
  };
  const tour = setInterval(() => {
    if (in_view && !calm.matches && !document.hidden && !screen.matches(":hover,:focus-within"))
      show(EXAMPLES[(EXAMPLES.indexOf(current) + 1) % EXAMPLES.length]!);
  }, TOUR_STEP_MS);
  stage.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-tv]");
    if (!button) return;
    clearInterval(tour);
    show(by_id(button.dataset.tv!));
  });
}

function when_seen(first: () => void): void {
  new IntersectionObserver(([entry]) => {
    const enters = entry!.isIntersecting && !in_view;
    in_view = entry!.isIntersecting;
    if (enters) { first(); first = () => {}; }
  }, { threshold: .4 }).observe(section);
}
/** The pictures and the characters come from this website only when the section is one screen away. */
new IntersectionObserver(async (entries, observer) => {
  if (!entries.some((entry) => entry.isIntersecting)) return;
  observer.disconnect();
  section.classList.add("near");
  await load_characters(EXAMPLES);
  if (section.dataset.show === "lockers") show_lockers();
  else { show_screen(); when_seen(() => {}); }
  paint_characters();
}, { rootMargin: "100% 0px" }).observe(section);

// The review cards follow this script in the page.
addEventListener("DOMContentLoaded", () => {
  const faces = [
    { avatar: { character: "centurion", eyes: "deadpan" }, colour: "colour-steel" },
    { avatar: { character: "wizard", eyes: "round" }, colour: "colour-1" },
    { avatar: { character: "toadstool", eyes: "deadpan" }, colour: "colour-2" },
    { avatar: { character: "diver", eyes: "round" }, colour: "colour-4" },
  ] as const;
  for (const look of faces)
    for (const slot of document.querySelectorAll(`[data-face="${look.avatar.character}"]`))
      slot.outerHTML = face(look, 36).text;
  paint_characters();
  void load_characters(faces);
});
