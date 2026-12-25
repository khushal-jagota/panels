import { feltLook } from "../src/lib/avatars/felt";
import { changeLook, react } from "../src/lib/avatars/motion";
import type { Avatar } from "../../server/managers/logic/avatar";
import { felt_face } from "./felt_face";
import { CLAUDE, GPT } from "./logos";

const COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.8"/><path d="M15.5 8.5V6.8A2.8 2.8 0 0 0 12.700 4H6.800A2.800 2.800 0 0 0 4 6.800v5.900a2.800 2.800 0 0 0 2.800 2.800h1.700"/></svg>';
const TICK = '<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.500 4.500 5L19 7"/></svg>';
const DOCS = "https://regularstaff.com/docs/";
const COPIED_MS = 1900, FACE_PX = 120;
const looking = (eyes: Avatar["eyes"]): Avatar => ({ character: "terminal", eyes });

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** Names the docs page that the reader is on, or the start of the docs. The canonical link is the public address, also in a preview. */
function question(): string {
  const page = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  return `Read ${page?.startsWith(DOCS) ? page : DOCS} and open other pages from its menu when you need them. Then answer my questions about Regular Staff.`;
}

/** Adds the one Ask AI button. */
export function add_ask_button(): void {
  const message = question(), query = encodeURIComponent(message), float = document.createElement("div");
  float.className = "float";
  float.innerHTML = `<div class="ask up right"><span class="peek"><canvas aria-hidden="true"></canvas></span><span class="coins"><span class="coin">${CLAUDE}</span><span class="coin">${GPT}</span></span>${TICK}
<button class="ask-b" type="button" aria-haspopup="menu" aria-expanded="false"><span class="ask-l" aria-live="polite"><span>Ask AI</span><span aria-hidden="true">Copied</span></span></button>
<div class="ask-m" role="menu" aria-label="Ask AI">
<a role="menuitem" tabindex="-1" target="_blank" rel="noopener" href="https://claude.ai/new?q=${query}"><span class="claude" style="display:contents">${CLAUDE}</span>Claude</a>
<a role="menuitem" tabindex="-1" target="_blank" rel="noopener" href="https://chatgpt.com/?q=${query}">${GPT}ChatGPT</a>
<button role="menuitem" tabindex="-1" type="button">${COPY}Copy for another AI</button></div></div>`;
  document.body.append(float);

  const root = float.querySelector<HTMLElement>(".ask")!, button = root.querySelector<HTMLElement>(".ask-b")!;
  const menu = root.querySelector<HTMLElement>(".ask-m")!, items = [...menu.children] as HTMLElement[];
  const face = felt_face(root.querySelector("canvas")!, looking("round"), "colour-4", FACE_PX);
  const make_eyes = (eyes: Avatar["eyes"]) => { changeLook(face, feltLook(looking(eyes), "colour-4"), "quiet"); react(face, true); };
  let timer = 0;

  function set_open(open: boolean, focus = false): void {
    if (open) {
      root.classList.remove("done");
      root.style.setProperty("--menu", `${menu.offsetHeight + 8}px`);
    }
    root.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
    if (open && focus) items[0]!.focus();
  }
  button.addEventListener("click", (event) => {
    react(face);
    // A key press has no detail. It moves the focus into the menu.
    set_open(!root.classList.contains("open"), event.detail === 0);
  });
  items[0]!.addEventListener("click", () => set_open(false));
  items[1]!.addEventListener("click", () => set_open(false));
  items[2]!.addEventListener("click", async () => {
    set_open(false);
    const copied = await copy(message);
    root.querySelector(".ask-l>span+span")!.textContent = copied ? "Copied" : "Not copied";
    root.classList.add("done");
    button.focus({ preventScroll: true });
    if (copied) make_eyes("joy");
    clearTimeout(timer);
    timer = window.setTimeout(() => { root.classList.remove("done"); if (copied) make_eyes("round"); }, COPIED_MS);
  });
  root.addEventListener("keydown", (event) => {
    if (!root.classList.contains("open")) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") { set_open(false); button.focus(); }
    else if (event.key === "Tab") set_open(false);
    else if (event.key === "ArrowDown") { event.preventDefault(); items[(at + 1) % items.length]!.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); items[at < 1 ? items.length - 1 : at - 1]!.focus(); }
  });
  document.addEventListener("click", (event) => { if (!root.contains(event.target as Node)) set_open(false); });
}
