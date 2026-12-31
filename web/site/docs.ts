import { add_ask_button } from "./ask";

const MAC_APP = "https://github.com/regularstaff/regular-staff/releases/latest/download/Panels-mac-arm64.dmg";
const TIP_DELAY_MS = 120, TIP_WIDTH = 290, EDGE = 12, GAP = 9;
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

add_ask_button();

/** An iPad also says that it is a Mac, but it has a touch screen. */
if (navigator.platform.startsWith("Mac") && !navigator.maxTouchPoints) {
  const get = find<HTMLAnchorElement>(".get")!;
  get.href = MAC_APP;
  get.textContent = "Download for macOS";
}

/** GitHub's "latest" address is always the Mac release. A press on a Linux button finds the newest Linux one. */
const RELEASES = "https://api.github.com/repos/regularstaff/regular-staff/releases?per_page=100", LINUX = /\/linux-v([\d.]+)\/(Regular-Staff\.(?:deb|rpm))$/;
type Release = { draft: boolean; prerelease: boolean; assets: { name: string; browser_download_url: string }[] };
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/linux-v"]')) link.addEventListener("click", async (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  let newest = link.href;
  try {
    const answer = await fetch(RELEASES, { signal: AbortSignal.timeout(4000) });
    const file = LINUX.exec(link.href)![2];
    const version = (url: string) => LINUX.exec(url)?.[1] ?? "";
    for (const release of answer.ok ? await answer.json() as Release[] : []) {
      const url = release.draft || release.prerelease ? "" : release.assets.find((one) => one.name === file)?.browser_download_url ?? "";
      if (version(url).localeCompare(version(newest), "en", { numeric: true }) > 0) newest = url;
    }
  } catch { /* The version in the page also works, because the app updates itself. */ }
  location.assign(newest);
});

/** The reader chooses light or dark. A script in the head of the page sets a saved choice before the first paint. */
const APPEARANCE_KEY = "docs.appearance", looks = find(".looks")!;
function show_look(): void {
  let look: string | null = null;
  try { look = localStorage.getItem(APPEARANCE_KEY); } catch { look = document.documentElement.dataset.appearance ?? null; }
  if (look !== "light" && look !== "dark") look = null;
  set_look(look);
}
function set_look(look: string | null): void {
  if (look) document.documentElement.dataset.appearance = look;
  else delete document.documentElement.dataset.appearance;
  for (const button of looks.querySelectorAll<HTMLElement>("button")) button.setAttribute("aria-pressed", String(button.dataset.look === (look ?? "system")));
}
looks.addEventListener("click", (event) => {
  const chosen = (event.target as Element).closest<HTMLElement>("[data-look]")?.dataset.look;
  if (!chosen) return;
  const look = chosen === "system" ? null : chosen;
  set_look(look);
  try { if (look) localStorage.setItem(APPEARANCE_KEY, look); else localStorage.removeItem(APPEARANCE_KEY); } catch {}
  looks.hidePopover();
});
show_look();
/** The Back button can bring a page back as it was, and a choice in another tab counts here too. */
addEventListener("pageshow", show_look);
addEventListener("storage", show_look);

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
