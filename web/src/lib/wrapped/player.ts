import css from "./player.css?raw";
import { both, clamp, due, inkOn, keepAwake, loadPictures, loadStaff, out, part, type Who } from "./draw";
import { cast, nameOf, type Casting } from "./cast";
import { canFilm, film } from "./film";
import { MONTHS, type Look, type MonthLook } from "./looks";
import { parcel } from "./parcel";
import { pagePicture } from "./picture";
import { FOUND, SCENES, card_face, row_face, type Room, type Scene } from "./scenes";

/** One finished month. The home filled in every number before it saved this. */
export type Wrapped = {
  month: string; name: string; staff: Who[]; opening: string; ending: string;
  screens: { fact: string; scene: string; lines: { size: "title" | "turn" | "note"; text: string }[]; remarks?: string[]; draws: any; lead: Who | { job: string } | null }[];
  type: { name: string; because: string[]; turn: string };
  tiles: [string, string][];
  /** The colors, if the page is not one month. */
  look?: number;
  /** Chooses the characters and the colors by chance. A `lead` with a `job` is then the one who got that job. */
  casting?: Casting;
  /** The words at the top of the last page, if they are not “Your” and the name. */
  last?: string;
  /** Private names. A text says [[0]] for the first one: the page shows its name, and a shared picture shows the other words. */
  names?: [name: string, shared: string][];
};
const named = (data: Wrapped, shared: boolean): Wrapped => !data.names?.length ? data : JSON.parse(JSON.stringify({ ...data, names: [] }).replace(/(^|"|[.?] )?\[\[(\d+)\]\]/g, (_, start = "", i) => {
  const text = data.names![i][shared ? 1 : 0]; return start + JSON.stringify(shared && start ? text[0].toUpperCase() + text.slice(1) : text).slice(1, -1);
}));
const dressed = (data: Wrapped) => {
  const look = data.look ?? Number(data.month.slice(5)); if (!data.casting) return { data, month: MONTHS[look] };
  const { staff, month } = cast(data.casting, data.casting.own && look), who = (one: any) => (one && "job" in one ? staff[Math.max(0, data.casting!.jobs?.indexOf(one.job) ?? 0)] : one);
  return { month, data: { ...data, staff, screens: data.screens.map((screen) => ({ ...screen, lead: who(screen.lead), draws: screen.draws.cast ? { ...screen.draws, cast: screen.draws.cast.map(who) } : screen.draws })) } };
};
/** The words of the page that are not from the month. A package for another kind of page can change them. */
export type Words = { /** Large above the present that opens the video. */ title: string; kicker: string; word: string; credit: string; address: string; call: string; /** The last page of the video, for a person who sees it and has none. */ ask: string; how: string };
const WORDS: Words = { title: "Your month, wrapped", kicker: "Your month, wrapped", word: "wrapped", credit: "Made by my staff", address: "regularstaff.com", call: "", ask: "What would your agents call you?", how: "" };
export type Player = { pages: Page[]; /** How many seconds the page that shows now needs. */ needs: () => number; away: () => void; hold: (page: number, at: number, again?: boolean) => void; count: number };
type Page = { scene: Scene; look: Look; html: string; draws: any; lead: Who; kind: string };
/** How long a finished page stands still, and how fast a person reads. */
const REST = 2.2, LAST_REST = 3.7, LETTERS_A_SECOND = 26;
/** The seconds that a page needs when it turns by itself: all has come, it stands still, and a person has read it to the end. */
function seconds_for({ html, scene, kind }: Page, speed: number, slide: number) {
  const comes = [...html.matchAll(/data-at="([\d.]+)"/g)].map(([, at]) => Number(at) + .7), letters = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().length;
  return Math.max(slide + Math.max(scene.ends, ...(kind === "ask" ? [] : comes)) / speed + (kind === "ask" ? LAST_REST : REST), slide + letters / LETTERS_A_SECOND);
}
const plain = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const icon = (path: string) => `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

function pages(data: Wrapped, own: Words, month: MonthLook): Page[] {
  const extra = (i: number): Who => { const [character, eyes, colour] = month.extras[i % month.extras.length]; return { character, eyes, colour }; };
  const words = (lines: { size: string; text: string }[], /** Who a light finds. Nobody reads the name before that. */ found?: Who & { name?: string }) => {
    const names = found && [found.name, nameOf(found.character), found.character].filter((one) => one !== undefined).map((one) => one.replace(/[^\p{L}\p{N} ]/gu, "\\$&")).join("|"); let at = .2, name = names && RegExp(`(?<!\\p{L})(?:${names})(?!\\p{L})[.,:;!?]*`, "iu");
    return lines.map(({ size, text }) => {
      const tag = size === "title" ? "h1" : size === "turn" ? "h2" : "p", when = at, told = name && name.exec(text); at += size === "title" ? 1.6 : 1.3; let inside = plain(text);
      if (told) { name = ""; at = FOUND + 1.1; const rest = text.slice(told.index + told[0].length); inside = `${plain(text.slice(0, told.index))}<span class="found" data-at="${FOUND}">${plain(told[0])}</span>${rest && `<span data-at="${FOUND + .3}">${plain(rest)}</span>`}`; }
      return `<${tag} data-at="${when.toFixed(1)}" class="${size === "note" ? "n" : text.length > 52 ? "long" : ""}">${inside}</${tag}>`;
    }).join("");
  };
  const list: Page[] = [{ kind: "cover", scene: SCENES.cover, look: month.cover, draws: {}, lead: data.staff[0], html: `<p class="k" data-at="2.1">${plain(own.kicker)}</p><h1 class="month" data-at="2.2">${data.name}</h1>${data.opening && `<h2 data-at="3">${plain(data.opening)}</h2>`}` }];
  let next = 0;
  data.screens.forEach((screen, i) => {
    const look = month.screens[i % month.screens.length], title = screen.lines.find((line) => line.size === "title")!;
    const html = screen.scene === "hits"
      ? `<h1 data-at=".1" class="long">${plain(title.text)}</h1>${screen.lines.filter((line) => line !== title).slice(0, 1).map((line) => `<p class="n" data-at=".3">${plain(line.text)}</p>`).join("")}<ol>${screen.draws.rows.map((row: any, k: number) => `<li data-row="${k}" data-at="${(.5 + k * .22).toFixed(2)}"><div><b class="w">“${plain(row.word)}”</b><small>${plain(screen.remarks![k])}</small></div><em>${row.count}</em></li>`).join("")}</ol>`
      : words(screen.lines, screen.scene === "spotlight" ? screen.draws.cast?.[0] ?? data.staff[0] : undefined);
    list.push({ kind: screen.scene, scene: SCENES[screen.scene], look, draws: screen.draws, lead: (screen.lead as Who | null) ?? extra(screen.scene === "hits" ? 0 : next++), html });
  });
  list.push({ kind: "type", scene: SCENES.type, look: month.type, draws: { plate: data.name }, lead: data.staff[0], html: `<p class="k" data-at=".1">Your type in ${data.name}</p><h1 data-at=".25">${plain(data.type.name)}</h1>${data.type.because.map((line, i) => `<p class="n" data-at="${(1.4 + i * .7).toFixed(1)}">${plain(line)}</p>`).join("")}<h2 data-at="3.8">${plain(data.type.turn)}</h2>` });
  const tiles = data.tiles.slice(0, 6), colour = (i: number) => { const [b, f] = month.tiles[i % month.tiles.length]; return `--b:${b};--f:${f}`; };
  list.push({ kind: "end", scene: SCENES.end, look: month.end, draws: {}, lead: data.staff[0], html: `<p class="name">${plain(data.last || `Your ${data.name}`)}</p><div class="q" style="--rows:${Math.ceil(tiles.length / 2) + 1}">${tiles.map(([value, label], i) => `<div data-tile="${i}" data-at="${(.1 + i * .1).toFixed(1)}" style="${colour(i)}"><b>${plain(value)}</b><small>${plain(label)}</small></div>`).join("")}<div class="you" data-tile="you" data-at=".8" style="--b:${month.type.bg};--f:${month.type.fg}"><b>${plain(data.type.name)}</b><small>your ${data.name}</small></div><div data-last data-at="1" style="--b:${month.end.a};--f:${month.end.b}"><b>${plain(data.ending)}</b></div></div>` });
  return list;
}

/** Makes the words of a card smaller until they stand inside its stitches and beside its characters. */
function fit_card(card: HTMLElement, wide: boolean, k: number) {
  const STITCHES = 11, last = "last" in card.dataset, you = card.dataset.tile === "you", words = [...card.children] as HTMLElement[], lines = document.createRange(), { width, height } = card.getBoundingClientRect(), w = width / k, h = height / k;
  const over_row = last ? h - row_face(w, h, wide) * 1.24 : 0, foot = last && !wide ? over_row : h - STITCHES, side = last ? w - STITCHES : w - card_face(w, h, wide, you) * 1.04, set = (name: string, value: string | number) => card.style.setProperty(name, String(value));
  const text = (el: Element) => { lines.selectNodeContents(el); return lines.getBoundingClientRect(); };
  const fits = () => { const at = card.getBoundingClientRect(); return words.every((el) => { const own = el.getBoundingClientRect(), { right } = text(el); return (own.top - at.top) / k >= STITCHES && (own.bottom - at.top) / k <= foot && (right - at.left) / k <= (last && (own.bottom - at.top) / k > over_row ? w * .46 : side) && right <= own.right + k; }); };
  set("--fit", 1); set("--value", 1); card.classList.remove("breaks");
  // A long number gets a little smaller before it takes two lines.
  if (!last && !you) { const room = side - 14; set("--room", `${room}px`); card.classList.add("whole"); const over = text(words[0]).width / k / room; card.classList.toggle("whole", over <= 1.25); if (over > 1 && over <= 1.25) set("--value", (.99 / over).toFixed(3)); }
  // A word breaks only if it is too long in small letters too.
  for (const smallest of [.76, .5]) { card.classList.toggle("breaks", smallest < .6); for (let size = 1; size >= smallest; size -= .04) { set("--fit", size.toFixed(2)); if (fits()) return; } }
}

export async function playWrapped(host: HTMLElement, all: Wrapped, assets: { wall: string; you: string }, /** Without it, a person cannot close the story. */ leave: (() => void) | null, more: { older?: { month: string; name: string; open: () => void }; save?: (picture: Blob, name: string) => void; quiet?: boolean; film?: boolean; /** The story is one part of a longer page. */ inside?: boolean; /** For the video: the cover starts as a present that opens, and the last page asks the person who sees it. */ present?: boolean; words?: Partial<Words> } = {}): Promise<Player> {
  const { older, quiet, inside } = more, { data, month } = dressed(named(all, !!quiet)), own = { ...WORDS, ...more.words };
  own.credit = own.credit.replace("{lead}", nameOf(data.staff[0].character));
  const list = pages(data, own, month); if (more.present) {
    Object.assign(list[0], { scene: SCENES.present, draws: { name: data.name, title: own.title } });
    list.push({ kind: "ask", scene: SCENES.ask, look: month.cover, draws: {}, lead: data.staff[0], html: `<h1 data-at=".35">${plain(own.ask)}</h1><p data-at="1.54">${plain(own.how)}</p>` });
  } const still = matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.createElement("div"); root.className = "wrapped"; root.style.setProperty("--wall", `url("${assets.wall}")`); root.tabIndex = -1; root.setAttribute("role", inside ? "group" : "dialog"); root.setAttribute("aria-label", `Your ${data.name}, ${own.word}`);
  if (!document.getElementById("wrapped-css")) document.head.append(Object.assign(document.createElement("style"), { id: "wrapped-css", textContent: css }));
  await Promise.all([loadPictures(assets.wall, assets.you), loadStaff([...data.staff, ...month.extras.map(([character, eyes, colour]) => ({ character, eyes, colour })), ...list.map((page) => page.lead)]), document.fonts.load("40px WrappedSerif"), document.fonts.load("600 14px WrappedSans"), document.fonts.load("500 14px WrappedSans")]);
  root.innerHTML = list.map((page, i) => `<section class="${page.scene.class ?? ""} ${page.kind}" aria-label="${i + 1} of ${list.length}" style="--bg:${page.look.bg};--fg:${page.look.fg};--hi:${page.look.hi};--ledge:${page.look.ledge};--stitch:${page.look.stitch};--on-a:${inkOn(page.look.a)};--on-b:${inkOn(page.look.b)}"><canvas></canvas><div class="ledge"></div>${page.kind === "end" ? page.html : `<div class="x">${page.html}</div>`}</section>`).join("") +
    `<button class="round leave" type="button" aria-label="Close">${icon("M5 5l10 10M15 5 5 15")}</button><nav><div class="left"><div class="dots" aria-hidden="true">${list.map(() => "<i></i>").join("")}</div><span class="mark">${plain(own.address)}<span class="call">${plain(own.call)}</span></span></div><button class="round send" type="button" aria-label="Share this page">${icon("M10 12.5v-9M6.5 6.5 10 3l3.5 3.5M4 11v5.5h12V11")}<span>Share</span></button><button class="round" data-back type="button" aria-label="Back">${icon("M12.5 4.5 7 10l5.5 5.5")}</button><button class="round" data-next type="button"></button></nav>`;
  if (older) { const button = Object.assign(document.createElement("button"), { type: "button", className: "older" }); button.setAttribute("aria-label", `Open ${older.name}`); button.append(parcel(older.month, 34), Object.assign(document.createElement("span"), { textContent: older.name })); root.querySelector("section.end")!.append(button); }
  host.append(root); if (!quiet && !inside) root.focus({ preventScroll: true });
  const sections = [...root.querySelectorAll("section")], pens = sections.map((one) => one.querySelector("canvas")!.getContext("2d")!), timed = sections.map((one) => [...one.querySelectorAll<HTMLElement>("[data-at]")].map((el) => ({ el, at: Number(el.dataset.at) })));
  const rooms: (Room | null)[] = list.map(() => null); let now = 0, before = -1, way = 1, slide = 1, t = 0, life = 0, cheer = -99, frame = 0, clock = 0, nap = 0, asleep = 0, gone = false, seen = true;
  function room(i: number): Room {
    const known = rooms[i]; if (known) return known;
    const section = sections[i], w = root.clientWidth, h = root.clientHeight, wide = w / h >= .95, scale = quiet ? 3 : Math.min(2, devicePixelRatio || 1), canvas = pens[i].canvas; for (const { el } of timed[i]) el.style.transform = "";
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale); const base = section.getBoundingClientRect(), k = base.width / w || 1, measure = (el: Element) => { const b = el.getBoundingClientRect(); return { x: (b.x - base.x) / k, y: (b.y - base.y) / k, w: b.width / k, h: b.height / k }; }; // The page around the story can scale it.
    if (list[i].kind === "end") for (const card of section.querySelectorAll<HTMLElement>(".q>div")) fit_card(card, wide, k);
    const text = section.querySelector(".x"), x = text ? measure(text) : { x: 0, y: 0, w, h: 0 }, foot = h - 64, kind = list[i].scene.class, right = kind === "right", free = w - x.w - x.x * (right ? 0 : 1) - (right ? w - x.x - x.w : 0), side = Math.min(40, w * .03);
    const art = wide && kind !== "whole" ? { x: right ? side : w - free + 8, y: 30, w: free - 8 - side, h: foot - 30 } : { x: 0, y: x.y + x.h + 14, w, h: foot - x.y - x.h - 14 }, found = new Map<string, any>();
    return rooms[i] = { w, h, foot, wide, art, at: (selector) => { if (!found.has(selector)) { const el = section.querySelector(selector); if (!el) throw new Error(selector); found.set(selector, measure(el)); } return found.get(selector); } };
  }
  function draw(i: number, at: number) {
    const here = room(i), p = pens[i], page = list[i], scale = p.canvas.width / here.w;
    if (page.kind === "end") for (const el of sections[i].querySelectorAll<HTMLElement>("[data-tile]")) here.at(`[data-tile="${el.dataset.tile}"]`); if (page.kind === "end") here.at("[data-last]"); if (page.kind === "hits") for (let k = 0; k < 5; k++) here.at(`[data-row="${k}"]`);
    p.setTransform(scale, 0, 0, scale, 0, 0); p.clearRect(0, 0, here.w, here.h); p.save(); page.scene.draw(p, here, { t: at, life }, page.look, { draws: page.draws, lead: page.lead, all: data.staff, extra: { character: month.extras[i % month.extras.length][0], eyes: month.extras[i % month.extras.length][1], colour: month.extras[i % month.extras.length][2] }, month, cheer }); p.restore();
    for (const { el, at: starts } of timed[i]) { if (page.kind === "ask") { el.style.opacity = String(part(at, starts, .375)); continue; } const come = out(part(at, starts, .7)); el.style.opacity = String(come); el.style.transform = come < 1 ? page.kind === "hits" && el.dataset.row ? `translate3d(${(1 - out(part(at, starts, .55))) * -110}%,0,0)` : `translate3d(0,${((1 - come) * 26).toFixed(2)}px,0)` : ""; }
  }
  function place() {
    const v = both(clamp(slide)); sections.forEach((section, i) => { const shown = i === now || (i === before && slide < 1); section.style.visibility = shown ? "visible" : "hidden"; section.setAttribute("aria-hidden", String(i !== now)); if (!shown && Math.abs(i - now) > 1 && rooms[i]) { pens[i].canvas.width = 1; rooms[i] = null; } section.style.zIndex = i === now ? "2" : "1"; section.style.transform = i === now && slide < 1 ? `translate3d(${(1 - v) * 100 * way}%,0,0)` : i === before && slide < 1 ? `translate3d(${-v * 28 * way}%,0,0)` : ""; });
  }
  function marks() {
    root.classList.toggle("ends", now === 0 || now === list.length - 1); root.querySelectorAll(".dots i").forEach((dot, i) => dot.classList.toggle("on", i <= now)); root.querySelector<HTMLButtonElement>("[data-back]")!.disabled = now === 0; const next = root.querySelector("[data-next]")!, last = now === list.length - 1;
    next.innerHTML = icon(last ? "M4.2 8.2A6.3 6.3 0 1 1 4 12.4M4 3.8v4.6h4.6" : "M7.5 4.5 13 10l-5.5 5.5"); next.setAttribute("aria-label", last ? "Play again" : "Next");
  }
  function show(i: number, direction = Math.sign(i - now)) { if (i < 0 || i >= list.length || i === now) return; wake(); before = now; now = i; way = direction || 1; t = 0; life = 0; cheer = -99; slide = still.matches ? 1 : 0; if (still.matches) t = 99; place(); marks(); draw(now, t); run(); }
  /** The seconds after which nothing on a page moves by itself but eyes and what a scene says with `stirs`. */
  const stands = (i: number) => Math.max(list[i].scene.ends, ...timed[i].map(({ at }) => at + .7)) + 1;
  /** The time goes on while the page sleeps. */
  function wake() { if (!nap) return; clearTimeout(nap); nap = 0; const slept = (performance.now() - asleep) / 1000; life += slept; t += slept; }
  const forward = () => { if (now < list.length - 1) show(now + 1); else { wake(); cheer = life; if (still.matches) draw(now, 99); else run(); } }, back = () => show(now - 1);
  function tick(time: number) { frame = 0; const step = Math.min(.05, (time - clock) / 1000 || 0); clock = time; if (slide < 1) { slide = Math.min(1, slide + step / .5); place(); } if (slide > .62) t += step; life += step; due.at = Infinity; draw(now, t); if (still.matches || document.hidden || !seen) return;
    // A finished page only blinks now and then. It sleeps until then, and does not draw the same picture again.
    const rest = slide >= 1 && t > stands(now) && life - cheer > 2 ? due.at - life : 0;
    if (rest > .05) { asleep = performance.now(); if (rest < Infinity) nap = window.setTimeout(run, rest * 1000 + 1); } else run(); }
  function run() { wake(); if (!frame && !still.matches && !gone) { clock = performance.now(); frame = requestAnimationFrame(tick); } }
  const away = (then = leave) => { if (gone) return; gone = true; clearTimeout(nap); cancelAnimationFrame(frame); size.disconnect(); view.disconnect(); keys.removeEventListener("keydown", key as EventListener); document.removeEventListener("visibilitychange", run); root.remove(); then?.(); };
  /** The page as a tall picture, with the address on it. The person sees it before anyone else can. */
  let sheet: HTMLElement | null = null, address = "";
  const shut = () => { sheet?.remove(); sheet = null; URL.revokeObjectURL(address); root.querySelector<HTMLElement>(".send")?.focus({ preventScroll: true }); };
  const ledge = ({ kind }: Page) => ({ address: own.address, credit: own.credit, call: ["cover", "end", "ask"].includes(kind) ? own.call : "" });
  /** The whole story as a video. The browser of the person makes it, from the same copy as the pictures: without private names. */
  async function roll(panel: HTMLElement) {
    const close = `<button class="round" data-shut type="button" aria-label="Back to the page">${icon("M5 5l10 10M15 5 5 15")}</button>`, stopped = () => gone || sheet !== panel, say = (words: string) => { panel.innerHTML = `<p role="alert">${words}</p>${close}`; };
    panel.innerHTML = `<canvas class="reel"></canvas><p role="status"></p>${close}`; if (!await canFilm()) return say("This browser cannot make a video. Open this page in Chrome, Edge or Safari.");
    const hidden = Object.assign(document.createElement("div"), { className: "wrapped-hidden" }), status = panel.querySelector("p")!; (document.querySelector(".wrapped")!.parentElement ?? document.body).append(hidden); let made: Blob | null = null, copy: Player | null = null;
    try {
      const played = copy = await playWrapped(hidden, all, assets, () => {}, { quiet: true, present: true, words: own }), { pages: reel } = played, found = hidden.querySelectorAll("section"), FASTER = 1.25, SLIDE = .27; let last = -1;
      made = await film({ count: reel.length, seconds: (i) => (i ? seconds_for(reel[i], FASTER, SLIDE) : seconds_for(reel[i], 1, 0)), paint: (i, at, onto) => { played.hold(i, i ? at * FASTER : at, i === last); // The first picture is what people see before it plays: the closed present.
          last = i; pagePicture(found[i], reel[i].look, reel[i].scene.class === "over", ledge(reel[i]), onto); } },
        panel.querySelector("canvas")!, (part) => { status.textContent = `Making your video on this computer. Keep this page open in front. ${Math.round(part * 100)}%`; }, stopped);
    } catch (error) { console.error(error); if (!stopped()) say("The video did not work in this browser. Try Chrome, or share a page as a picture."); } finally { copy?.away(); hidden.remove(); }
    if (!made || stopped()) return; const name = `${data.name.toLowerCase().replace(/\s+/g, "-")}-${own.word.toLowerCase()}.mp4`; offer(panel, made, name, `<video src="${address = URL.createObjectURL(made)}" autoplay muted loop playsinline controls></video>`, `${Math.max(1, Math.round(made.size / 1e6))} MB. Nobody gets this until you send it.`, "Save video", close);
  }
  function offer(panel: HTMLElement, blob: Blob, name: string, shown: string, note: string, save: string, close: string, more_pills = "") {
    const file = new File([blob], name, { type: blob.type }), can = navigator.canShare?.({ files: [file] });
    panel.innerHTML = `${shown}<p>${note}</p><div><button type="button" class="pill" data-save>${save}</button>${can ? '<button type="button" class="pill" data-share>Share</button>' : ""}${more_pills}</div>${close}`;
    panel.onclick = (e) => { const button = (e.target as Element).closest("button"); if (button?.hasAttribute("data-save")) { if (more.save) more.save(blob, name); else Object.assign(document.createElement("a"), { href: address, download: name }).click(); } else if (button?.hasAttribute("data-share")) navigator.share({ files: [file] }).catch(() => {}); else if (button?.hasAttribute("data-film")) { URL.revokeObjectURL(address); void roll(panel); } else if (button || e.target === panel) shut(); };
    panel.querySelector<HTMLElement>("[data-save]")!.focus({ preventScroll: true });
  }
  async function send() {
    if (sheet) return; const page = list[now], panel = sheet = document.createElement("div"); panel.className = "sheet"; panel.style.setProperty("--ledge", page.look.ledge); panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Share this page"); root.append(panel);
    // The press that closes this view must not also turn the page behind it.
    for (const kind of ["pointerdown", "pointerup", "click"]) panel.addEventListener(kind, (e) => e.stopPropagation());
    const hidden = Object.assign(document.createElement("div"), { className: "wrapped-hidden" }); (document.querySelector(".wrapped")!.parentElement ?? document.body).append(hidden); let canvas: HTMLCanvasElement;
    try { keepAwake(true); const copy = await playWrapped(hidden, all, assets, () => {}, { quiet: true, words: own }); copy.hold(now, 99); canvas = pagePicture(hidden.querySelectorAll("section")[now], page.look, page.scene.class === "over", ledge(page)); copy.away(); } finally { keepAwake(false); hidden.remove(); }
    const picture = await new Promise<Blob>((done) => canvas.toBlob((made) => done(made!), "image/png")); if (sheet !== panel) return; address = URL.createObjectURL(picture);
    offer(panel, picture, `${data.name.toLowerCase().replace(/\s+/g, "-")}-${own.word.toLowerCase()}-${now + 1}.png`, `<img src="${address}" alt="This page of your ${data.name}, as a picture">`, "Nobody gets this until you send it.", "Save picture", `<button class="round" data-shut type="button" aria-label="Back to the page">${icon("M5 5l10 10M15 5 5 15")}</button>`, more.film ? '<button type="button" class="pill" data-film>Make a video of all pages</button>' : "");
  }
  let from: { x: number; y: number } | null = null, swiped = 0;
  root.addEventListener("pointerdown", (e) => { from = { x: e.clientX, y: e.clientY }; });
  root.addEventListener("pointerup", (e) => { if (!from || sheet) return; const x = e.clientX - from.x, y = e.clientY - from.y; from = null; if (Math.abs(x) > 44 && Math.abs(x) > Math.abs(y) * 1.4) { swiped = performance.now(); if (x < 0) forward(); else back(); } });
  root.addEventListener("click", (e) => { if (sheet) return; if (performance.now() - swiped < 350) return; const button = (e.target as Element).closest("button"); if (button?.classList.contains("send")) { e.stopPropagation(); void send(); } else if (button?.classList.contains("leave")) away(); else if (button?.classList.contains("older")) away(older!.open); else if (button?.hasAttribute("data-next")) { if (now === list.length - 1) show(0, 1); else forward(); } else if (button) back(); else if (e.clientX - root.getBoundingClientRect().x < root.getBoundingClientRect().width * .3) back(); else forward(); });
  const key = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey) return; const button = (e.target as Element).closest?.("button"); if (sheet) { if (e.key !== "Escape") return; shut(); } else if (e.key === "Escape") { if (inside || !leave || e.repeat) return; away(); } else if (["ArrowRight", "PageDown"].includes(e.key) || ([" ", "Enter"].includes(e.key) && !button)) forward(); else if (["ArrowLeft", "PageUp"].includes(e.key)) back(); else return; e.preventDefault(); e.stopPropagation(); };
  const keys = inside ? root : window; if (!quiet) keys.addEventListener("keydown", key as EventListener); const view = new IntersectionObserver(([one]) => { seen = one.isIntersecting; if (seen) run(); }); if (inside) view.observe(root); document.addEventListener("visibilitychange", run);
  const size = new ResizeObserver(() => { rooms.fill(null); place(); draw(now, t); }); size.observe(root);
  if (still.matches) t = 99; else if (inside) t = life = 2.2; // A visitor sees the people at once.
  place(); marks(); draw(0, t); run();
  return { pages: list, needs: () => seconds_for(list[now], 1, .31), away: () => away(), hold(i: number, at: number, again = false) { clearTimeout(nap); nap = 0; life = at; if (!again) { cancelAnimationFrame(frame); frame = 1; now = i; before = -1; slide = 1; rooms[i] = null; place(); marks(); } draw(i, at); }, count: list.length };
}
