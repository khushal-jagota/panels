import type { Avatar } from "../../server/managers/logic/avatar";
import { add_ask_button } from "./ask";
import { felt_face } from "./felt_face";

const MAC_APP = "https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg";
const TIP_DELAY_MS = 120, TIP_WIDTH = 290, EDGE = 12, GAP = 9;
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

const cover = find<HTMLCanvasElement>(".cover canvas")!, { character, eyes, colour } = cover.dataset;
felt_face(cover, { character, eyes } as Avatar, colour!, 116);
add_ask_button();

/** An iPad also says that it is a Mac, but it has a touch screen. */
if (navigator.platform.startsWith("Mac") && !navigator.maxTouchPoints) {
  const get = find<HTMLAnchorElement>(".get")!;
  get.href = MAC_APP;
  get.textContent = "Download for macOS";
}

/** The menu shows the page that is open. On a phone it has no size until it opens. */
const list = find(".list")!, group = find(".list [aria-current]")!.closest("section")!;
function show_open_page(): void {
  const top = group.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  if (top + group.offsetHeight > list.clientHeight) list.scrollTop = top;
}
show_open_page();
const bars = find(".bars")!;
bars.addEventListener("click", () => {
  bars.setAttribute("aria-expanded", String(document.body.classList.toggle("menu")));
  show_open_page();
});

/** The button does not stand over the text that you read. At the end of the page there is room for it. */
const float = find(".float")!, STEP = 8, END = 40;
let last_y = scrollY;
addEventListener("scroll", () => {
  const moved = scrollY - last_y, at_end = innerHeight + scrollY > document.body.scrollHeight - END;
  if (Math.abs(moved) < STEP && !at_end) return;
  last_y = scrollY;
  float.classList.toggle("away", moved > 0 && !at_end && scrollY > STEP && !float.querySelector(".ask.open"));
}, { passive: true });

/** "On this page" marks the section that you read. */
const headings = [...document.querySelectorAll<HTMLAnchorElement>(".out a")];
function mark_heading(): void {
  let on = headings.findLast((link) => document.getElementById(link.hash.slice(1))!.getBoundingClientRect().top < innerHeight * .32);
  if (innerHeight + scrollY > document.body.scrollHeight - 4) on = headings.at(-1);
  for (const link of headings) link.classList.toggle("on", link === on);
}
addEventListener("scroll", mark_heading, { passive: true });
mark_heading();

/** A link to another page says what that page is about. */
let tip: HTMLElement | null = null, wait = 0;
function hide_tip(): void {
  clearTimeout(wait);
  tip?.remove();
  tip = null;
  find(".w.on")?.classList.remove("on");
}
function show_tip(link: HTMLElement): void {
  hide_tip();
  const at = link.getClientRects()[0]!, name = document.createElement("b"), line = document.createElement("small");
  name.textContent = link.dataset.name!;
  line.textContent = link.dataset.line!;
  tip = document.createElement("div");
  tip.className = "tip";
  tip.append(name, line);
  document.body.append(tip);
  link.classList.add("on");
  const above = at.bottom + tip.offsetHeight + GAP * 2 > innerHeight;
  tip.style.left = `${Math.max(EDGE, Math.min(at.left - 10, innerWidth - TIP_WIDTH - EDGE))}px`;
  tip.style.top = `${scrollY + (above ? at.top - tip.offsetHeight - GAP : at.bottom + GAP)}px`;
}
const link_of = (event: Event) => (event.target as Element).closest?.<HTMLElement>(".w[data-name]");
document.addEventListener("pointerover", (event) => {
  const link = link_of(event);
  if (!link || event.pointerType === "touch") return;
  clearTimeout(wait);
  wait = window.setTimeout(() => show_tip(link), TIP_DELAY_MS);
});
document.addEventListener("pointerout", (event) => { if (link_of(event)) hide_tip(); });
document.addEventListener("focusin", (event) => { const link = link_of(event); if (link?.matches(":focus-visible")) show_tip(link); });
document.addEventListener("focusout", hide_tip);
