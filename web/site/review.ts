import type { Avatar } from "../../server/managers/logic/avatar";
import type { AvatarMotion } from "../src/lib/avatars/motion";
import { felt_face } from "./felt_face";

interface Story { away(): void }
/** `site/performance-review/player.js` gives this. The same player is in the package that a person downloads. */
declare global { interface Window { play_review?: (host: HTMLElement, story: unknown) => Promise<Story> } }

const PAGE_MS = 5200, LONG_PAGE_MS = 6800, ANSWER_MS = 2600, EMPTY_WALL = 510, ADDRESS = "https://regularstaff.com/review";
const phone = matchMedia("(max-width:700px)"), stacked = matchMedia("(max-width:1100px)"), calm = matchMedia("(prefers-reduced-motion: reduce)");
const stages = [...document.querySelectorAll<HTMLElement>(".stage")];

/** The story is drawn at its own width, then scaled into the hole of the picture. */
function fit(): void {
  for (const stage of stages) {
    if (!stage.clientWidth) continue;
    const W = Number(stage.dataset.w), H = Number(stage.dataset.h), canvas = stage.firstElementChild as HTMLElement, surf = canvas.firstElementChild as HTMLElement, ui = surf.firstElementChild as HTMLElement;
    // Below the words, the wide picture loses the empty wall at its left.
    const wall = stacked.matches && !phone.matches ? EMPTY_WALL : 0;
    const scale = stacked.matches ? stage.clientWidth / (W - wall) : Math.max((stage.clientWidth * 1.14) / W, stage.clientHeight / H);
    if (stacked.matches) stage.style.height = `${H * scale}px`; else stage.style.height = "";
    Object.assign(canvas.style, { width: `${W}px`, height: `${H}px`, transform: `translateX(${-wall * scale}px) scale(${scale})` });
    const width = Number(ui.dataset.width), hole = surf.offsetWidth;
    Object.assign(ui.style, { width: `${width}px`, height: `${(width * surf.offsetHeight) / hole}px`, transform: `scale(${hole / width})` });
  }
}

let story: Story | undefined, playing: HTMLElement | undefined, touched = false, timer = 0, in_view = true;
/** The pages turn by themselves until the visitor turns one. */
function turn_later(): void {
  clearTimeout(timer);
  if (touched || calm.matches) return;
  const long = playing?.querySelector(".hits[aria-hidden=false],.end[aria-hidden=false]");
  timer = window.setTimeout(() => {
    if (in_view && !document.hidden) playing?.querySelector<HTMLElement>("[data-next]")?.click();
    turn_later();
  }, long ? LONG_PAGE_MS : PAGE_MS);
}
const text = fetch("./performance-review/story.json").then((answer) => answer.json());
async function play(): Promise<void> {
  const host = stages.find((stage) => stage.classList.contains(phone.matches ? "upright" : "wide"))!.querySelector<HTMLElement>(".ui")!;
  if (host === playing || !window.play_review) return;
  story?.away();
  playing = host;
  story = await window.play_review(host, await text);
  turn_later();
}
for (const stage of stages) {
  stage.addEventListener("pointerdown", () => { touched = true; clearTimeout(timer); });
  stage.addEventListener("keydown", () => { touched = true; clearTimeout(timer); });
  new IntersectionObserver((entries) => { if (stage.clientWidth) in_view = entries.at(-1)!.isIntersecting; }).observe(stage);
}

const answer = (button: HTMLElement, words: string) => {
  const before = (button.dataset.words ??= button.textContent!);
  button.textContent = words;
  setTimeout(() => (button.textContent = before), ANSWER_MS);
};
async function copy(words: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(words); return true; } catch { /* An old browser, or a page in a frame. */ }
  const field = Object.assign(document.createElement("textarea"), { value: words });
  Object.assign(field.style, { position: "fixed", top: "0", opacity: "0" });
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  return copied;
}
const paste = document.querySelector<HTMLElement>("#text")!, copy_key = document.querySelector<HTMLElement>("#copy")!, send_key = document.querySelector<HTMLElement>("#send")!;
copy_key.addEventListener("click", async () => {
  if (await copy(paste.textContent!)) return answer(copy_key, "Copied");
  getSelection()?.selectAllChildren(paste);
  answer(copy_key, "Press copy now");
});
send_key.addEventListener("click", async () => {
  if (navigator.share) return void navigator.share({ title: document.title, url: ADDRESS }).catch(() => {});
  answer(send_key, (await copy(ADDRESS)) ? "Address copied" : "regularstaff.com/review");
});

const faces: AvatarMotion[] = [];
new IntersectionObserver((entries, watch) => {
  if (!entries.some((entry) => entry.isIntersecting)) return;
  watch.disconnect();
  for (const tile of document.querySelectorAll<HTMLElement>("[data-face]")) {
    const [character, eyes, colour] = tile.dataset.face!.split(" "), holder = document.createElement("felt-face"), canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    holder.append(canvas);
    tile.append(holder);
    faces.push(felt_face(canvas, { character, eyes } as Avatar, colour!, holder.offsetWidth));
  }
}, { rootMargin: "600px" }).observe(document.querySelector(".facts")!);

fit();
addEventListener("resize", () => { fit(); void play(); });
addEventListener("DOMContentLoaded", () => void play());
// Safari on an iPhone can show a press only when the page listens for touches.
document.addEventListener("touchstart", () => {}, { passive: true });
