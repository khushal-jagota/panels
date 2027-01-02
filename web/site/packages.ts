import {when, warning} from "../src/lib/packages/setup";
import { animate, face, load_characters, paint_characters, picture } from "./characters";
import { html, Html, markdown } from "./html";
import { example_cards, read_cards, read_inside, type Card, type Inside, type Stage, type Worker } from "./list";

declare const SERVICE_NAMES: Record<string,string>;
const DOWNLOAD = "https://github.com/regularstaff/regular-staff/releases/latest/download/Regular-Staff.dmg";
const GUIDE = "./docs/install-it";
const OWN = "own", INSTRUCTIONS = "instructions";

const icon = (path: string, kind = "") => new Html(`<svg class="${kind}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`);
const DOWN = icon('<path d="m7 10 5 5 5-5"/>', "ch"), PLUS = icon('<path d="M12 6v12M6 12h12"/>');
const BACK = icon('<path d="m14 7-5 5 5 5"/>'), SEARCH = icon('<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>');
const SEAL = html`<svg class="seal" viewBox="0 0 24 24" role="img" aria-label="Official"><path fill="currentColor" d="M12 1.8l2.7 2 3.3-.3 1.3 3.1 2.9 1.7-.7 3.3.7 3.3-2.9 1.7-1.3 3.1-3.3-.3-2.7 2-2.7-2-3.3.3-1.3-3.1-2.9-1.7.7-3.3-.7-3.3 2.9-1.7L6 3.5l3.3.3z"/><path d="m8 11.8 2.8 2.8 5.2-5.4" fill="none" stroke="#fbf7f0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const seal = (card: Card) => card.official ? SEAL : null;

const split = document.querySelector<HTMLElement>(".split")!;
const list = split.querySelector<HTMLElement>(".dir-list")!, detail = split.querySelector<HTMLElement>(".det")!;
const search = split.querySelector<HTMLInputElement>("input")!;
split.querySelector(".find")!.insertAdjacentHTML("afterbegin", SEARCH.text);
let cards: readonly Card[] = example_cards, open = "coding", inside: Inside | null = null, list_scroll = 0, detail_drawn = false;
const phone = matchMedia("(max-width:700px)");
const open_card = () => cards.find(({ id }) => id === open);

const row = (id: string, picture_of: Html, title: Html, line: string) =>
  html`<button class="dir-row" data-package="${id}" aria-current="${open === id}" data-avatar-gaze>${picture_of}<span><b>${title}</b><span class="l">${line}</span></span></button>`;
const card_row = (card: Card) => row(card.id,
  html`<span class="face" style="background:var(--${card.colour}-deep)">${face(card, 56)}</span>`, html`${card.title}${seal(card)}`, card.line);
function draw_list(): void {
  const query = search.value.trim().toLowerCase();
  const found = cards.filter((card) => [card.title, card.line, ...card.workers].join(" ").toLowerCase().includes(query));
  const group = (title: string, members: Card[]) => members.length ? html`<h2>${title}</h2>${members.map(card_row)}` : null;
  list.innerHTML = html`${group("By Regular Staff", found.filter((card) => card.official))}${group("By other people", found.filter((card) => !card.official))}${
    found.length ? null : html`<p class="none">Nothing here for “${search.value.trim()}”.</p>`}${
    query ? null : row(OWN, html`<span class="face plus">${PLUS}</span>`, html`Let others hire your Manager`, "It makes a copy of itself without your private things.")}`.text;
  paint_characters();
}

const guidance = (text: string) => text.trim() ? html`<h4>Guidance</h4><div class="md">${markdown(text)}</div>` : null;
function stage_text(stage: Stage): Html {
  if (stage.ends) return html`<h3>${stage.name}</h3><p class="end">The work ends here.</p>`;
  return html`<h3>${stage.name}<small>${stage.paired ? "With you" : "With staff"}</small></h3>${guidance(stage.text)}${
    stage.questions.length ? html`<h4>Review questions</h4><ol class="qs">${stage.questions.map((question, index) => html`<li><i>${index + 1}</i>${question}</li>`)}</ol>` : null}${
    stage.proposal ? html`<h4>Staff instructions</h4><div class="md proposal">${stage.proposal}</div>` : null}`;
}
interface Part { mark: string; name: string; text: Html; }
function parts_of(key: string): Part[] {
  if (key === INSTRUCTIONS)
    return inside!.instructions.map(({ title, text }) => ({ mark: "", name: title, text: html`<h3>${title}</h3><div class="md">${markdown(text)}</div>` }));
  const { guidance: whole, stages } = inside!.workers[Number(key)]!;
  const across = whole.trim() ? [{ mark: "·", name: "Across the workflow", text: html`<h3>Across the workflow</h3>${guidance(whole)}` }] : [];
  return [...across, ...stages.map((stage, index) => ({ mark: String(index + 1), name: stage.name, text: stage_text(stage) }))];
}
function unfolded(key: string): Html {
  const parts = parts_of(key), first = parts.findIndex((part) => part.mark !== "·");
  return html`<div class="path"><nav class="rail" aria-label="${key === INSTRUCTIONS ? "Instructions" : "Stages"}">${parts.map((part, index) =>
    html`<button data-part="${index}" aria-current="${index === first}">${part.mark ? html`<i>${part.mark}</i>` : null}${part.name}</button>`)}</nav><div class="st">${parts[first]!.text}</div></div>`;
}
const fold_row = (key: string, name: string, line = "", model = "") =>
  html`<div class="un" data-key="${key}"><button data-fold aria-expanded="false"><span class="n">${name}${line ? html`<small>${line}</small>` : null}</span>${model ? html`<span class="run">${model}</span>` : null}${DOWN}</button><div class="fold" inert></div></div>`;
const worker_row = (worker: Worker, index: number) => fold_row(String(index), worker.name, worker.line, worker.model);
const fact = (name: string, text: string) => html`<div><dt>${name}</dt><dd>${text}</dd></div>`;
function inside_text({ connections=[],scripts=[],how_it_works, responsible_for, workers, instructions }: Inside): Html {
  return html`<dl class="facts">${fact("How it works", how_it_works)}${fact("Responsible for", responsible_for)}${scripts.length?fact("Runs",scripts.length+(scripts.length===1?" script":" scripts")+" on your computer"):null}</dl>
  ${connections.length?html`<h2 class="kick">Connections</h2>${connections.map(job=>html`<p><b>${job.name}</b> ${job.optional?"Optional":""}<br>${job.purpose}<br>${job.services.map(id=>SERVICE_NAMES[id]??id).join(" or ")}</p>`)}`:null}
  ${scripts.length?html`<h2 class="kick">Scripts</h2><p>${warning}</p>${scripts.map(script=>html`<details><summary>${script.name} · ${when(script.schedule)}. ${script.description}</summary><pre><code>${script.source}</code></pre></details>`)}`:null}${
    workers.length ? html`<h2 class="kick">Tasks</h2><div class="rows">${workers.map(worker_row)}</div>` : null}${
    instructions.length ? html`<div class="rows">${fold_row(INSTRUCTIONS, "Full instructions")}</div>` : null}`;
}
function package_text(card: Card): Html {
  const soon = card.example?.coming_soon;
  return html`<div class="inside">${picture(card, 300, 2.9, "hero-pic")}<div class="ihead"><h2>${card.title}${seal(card)}</h2>${
    soon ? html`<span class="soon">Coming soon</span>` : html`<a class="felt-key" href="${DOWNLOAD}">Download for macOS</a>`}</div><p class="iline">${card.line}</p>${
    soon ? null : html`<p class="have">For Apple Silicon Macs with macOS 15 or newer. On Linux? <a href="${GUIDE}">Read the install guide</a>.</p><p class="have">Already use Regular Staff? Hire this Manager in <b>Settings</b> → <b>Hire a Manager</b>.</p>`}<div class="body"></div></div>`;
}
const MAKE = html`<div class="make"><h2>Let others hire your Manager</h2><p>Send this message to one of your Managers in Regular Staff. It writes a draft. You decide whether to publish it for others to hire.</p><span class="say">Write a draft so other people can hire a Manager that works like you.</span></div>`;
async function draw_detail(): Promise<void> {
  const card = open_card();
  detail_drawn = true;
  detail.innerHTML = html`<button class="back" data-back>${BACK}Hire a Manager</button>${card ? package_text(card) : MAKE}`.text;
  paint_characters();
  if (!card) return;
  const body = detail.querySelector(".body")!, read = await read_inside(card).catch(() => null);
  if (!body.isConnected) return;
  inside = read;
  body.innerHTML = (read ? inside_text(read) : html`<p class="failed">This Manager did not load. Try again later.</p>`).text;
}

function pick(id: string): void {
  list_scroll = scrollY;
  // Back returns from a package to the list, which a phone shows one at a time.
  if (phone.matches) history.pushState({ package: id }, "");
  show_package(id);
}
function show_package(id: string): void {
  open = id;
  for (const other of list.querySelectorAll<HTMLElement>(".dir-row")) other.setAttribute("aria-current", String(other.dataset.package === id));
  split.setAttribute("data-picked", "");
  void draw_detail();
  scrollTo(0, 0);
  // The list is hidden on a phone, so the focus must move with the person.
  detail.querySelector<HTMLElement>(".back")!.focus({ preventScroll: true });
  animate(detail.lastElementChild!, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], 300);
}
function back_to_list(): void {
  split.removeAttribute("data-picked");
  scrollTo(0, list_scroll);
  list.querySelector<HTMLElement>("[aria-current=true]")?.focus({ preventScroll: true });
}
function fold(element: HTMLElement, content: Html | null): Animation {
  const from = element.offsetHeight;
  if (content) element.innerHTML = content.text;
  element.inert = !content;
  element.style.height = content ? "auto" : "0px";
  element.style.overflow = "hidden";
  const motion = animate(element, [{ height: `${from}px` }, { height: `${content ? element.offsetHeight : 0}px` }], 300);
  motion.onfinish = () => {
    if (content) element.style.overflow = "visible";
    else element.innerHTML = "";
  };
  return motion;
}
function toggle(button: HTMLElement): void {
  const chosen = button.parentElement!, before = detail.querySelector<HTMLElement>(".un[data-open]"), top = button.getBoundingClientRect().top;
  const set = (unit: HTMLElement, content: Html | null) => {
    unit.toggleAttribute("data-open", !!content);
    unit.querySelector("[data-fold]")!.setAttribute("aria-expanded", String(!!content));
    return fold(unit.querySelector<HTMLElement>(".fold")!, content);
  };
  let motion = before && set(before, null);
  if (before !== chosen) motion = set(chosen, unfolded(chosen.dataset.key!));
  // The row that a person pressed stays under the pointer while the other one closes above it.
  const hold = () => {
    scrollBy(0, chosen.getBoundingClientRect().top - top);
    if (motion!.playState === "running") requestAnimationFrame(hold);
  };
  if (top >= 0) hold();
  else chosen.scrollIntoView();
}
function show_part(button: HTMLElement): void {
  const unit = button.closest<HTMLElement>(".un")!, text = unit.querySelector(".st")!;
  for (const other of unit.querySelectorAll(".rail button")) other.setAttribute("aria-current", String(other === button));
  text.innerHTML = parts_of(unit.dataset.key!)[Number(button.dataset.part)]!.text.text;
  animate(text, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], 220);
}

split.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLElement>("button");
  if (!button) return;
  const { package: id, back, fold: folds, part } = button.dataset;
  if (id) pick(id);
  else if (back !== undefined) {
    if (history.state?.package) history.back();
    else back_to_list();
  }
  else if (folds !== undefined) toggle(button);
  else if (part) show_part(button);
});
addEventListener("popstate", ({ state }) => {
  if (state?.package) show_package(state.package);
  else back_to_list();
});
search.addEventListener("input", draw_list);

async function start(): Promise<void> {
  if (history.state?.package) {
    open = history.state.package;
    split.setAttribute("data-picked", "");
  }
  draw_list();
  void load_characters(example_cards);
  // The package that is open first waits for the list, so that a real one does not replace its example in view.
  const live = await read_cards().catch(() => null), before = open_card();
  if (live) {
    cards = live;
    draw_list();
    void load_characters(live);
  }
  if (!detail_drawn || before !== open_card()) await draw_detail();
}
void start();
