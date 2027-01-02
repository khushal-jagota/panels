/** Plays one explainer. The timing, the turn of a page and the sleep are those of the Wrapped player. */
import css from "@wrapped/player.css?raw";
import {
  both,
  clamp,
  due,
  inkOn,
  loadPictures,
  loadStaff,
  out,
  part,
  type Who,
} from "@wrapped/draw";
import type { Look } from "@wrapped/looks";
import type { Room } from "@wrapped/scenes";
import type { Scene } from "./felt";

export type Page = { scene: Scene; look: Look; html: string; name: string };
const icon = (path: string) =>
  `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
export async function play(
  host: HTMLElement,
  list: Page[],
  cast: Who[],
  assets: { wall: string; you: string },
  title: string,
  /** A press on a card at the end. */ address: (picked: number) => string,
  more = "",
) {
  const still = matchMedia("(prefers-reduced-motion: reduce)"),
    root = document.createElement("div");
  root.className = "wrapped";
  root.style.setProperty("--wall", `url("${assets.wall}")`);
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", title);
  if (!document.getElementById("wrapped-css"))
    document.head.append(
      Object.assign(document.createElement("style"), {
        id: "wrapped-css",
        textContent: css + more,
      }),
    );
  await Promise.all([
    loadPictures(assets.wall, assets.you),
    loadStaff(cast),
    document.fonts.load("40px WrappedSerif"),
    document.fonts.load("600 14px WrappedSans"),
    document.fonts.load("500 14px WrappedSans"),
  ]);
  root.innerHTML =
    list
      .map(
        (page, i) =>
          `<section class="${page.scene.class ?? ""} ${page.name}" aria-label="${i + 1} of ${list.length}" style="--bg:${page.look.bg};--fg:${page.look.fg};--hi:${page.look.hi};--ledge:${page.look.ledge};--stitch:${page.look.stitch};--on-a:${inkOn(page.look.a)};--on-b:${inkOn(page.look.b)}"><canvas></canvas><div class="ledge"></div>${page.html}</section>`,
      )
      .join("") +
    `<nav><div class="left"><div class="dots" aria-hidden="true">${list.map(() => "<i></i>").join("")}</div></div><button class="round" data-back type="button" aria-label="Back">${icon("M12.5 4.5 7 10l5.5 5.5")}</button><button class="round" data-next type="button"></button></nav>`;
  for (const link of root.querySelectorAll<HTMLAnchorElement>("a[data-pick]"))
    link.href = address(Number(link.dataset.pick));
  host.append(root);
  const sections = [...root.querySelectorAll("section")],
    pens = sections.map((one) =>
      one.querySelector("canvas")!.getContext("2d")!,
    ),
    timed = sections.map((one) =>
      [...one.querySelectorAll<HTMLElement>("[data-at]")].map((el) => ({
        el,
        at: Number(el.dataset.at),
      })),
    );
  const rooms: (Room | null)[] = list.map(() => null);
  let now = 0,
    before = -1,
    way = 1,
    slide = 1,
    t = 0,
    life = 0,
    frame = 0,
    clock = 0,
    nap = 0,
    asleep = 0;
  function room(i: number): Room {
    const known = rooms[i];
    if (known) return known;
    const section = sections[i],
      w = root.clientWidth,
      h = root.clientHeight,
      wide = w / h >= 0.95,
      scale = Math.min(2, devicePixelRatio || 1),
      canvas = pens[i].canvas;
    for (const { el } of timed[i]) el.style.transform = "";
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const base = section.getBoundingClientRect(),
      measure = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.x - base.x, y: b.y - base.y, w: b.width, h: b.height };
      };
    const x = measure(section.querySelector(".x")!),
      foot = h - 64,
      right = list[i].scene.class === "right",
      beside = wide && !list[i].scene.band,
      free = right ? x.x : w - x.w - x.x,
      side = Math.min(40, w * 0.03);
    const art = beside
        ? {
            x: right ? side : w - free + 8,
            y: 30,
            w: free - 8 - side,
            h: foot - 30,
          }
        : {
            x: wide ? side : 0,
            y: x.y + x.h + 14,
            w: wide ? w - 2 * side : w,
            h: foot - x.y - x.h - 14,
          },
      found = new Map<string, any>();
    return (rooms[i] = {
      w,
      h,
      foot,
      wide,
      art,
      at: (selector) => {
        if (!found.has(selector))
          found.set(selector, measure(section.querySelector(selector)!));
        return found.get(selector);
      },
    });
  }
  function draw(i: number, at: number) {
    const here = room(i),
      p = pens[i],
      page = list[i],
      scale = p.canvas.width / here.w;
    for (const el of sections[i].querySelectorAll<HTMLElement>("[data-pick]"))
      here.at(`[data-pick="${el.dataset.pick}"]`);
    p.setTransform(scale, 0, 0, scale, 0, 0);
    p.clearRect(0, 0, here.w, here.h);
    p.save();
    page.scene.draw(p, here, { t: at, life }, page.look);
    p.restore();
    for (const { el, at: starts } of timed[i]) {
      const come = out(part(at, starts, 0.7));
      el.style.opacity = String(come);
      el.style.transform =
        come < 1 ? `translate3d(0,${((1 - come) * 26).toFixed(2)}px,0)` : "";
    }
  }
  function place() {
    const v = both(clamp(slide));
    sections.forEach((section, i) => {
      const shown = i === now || (i === before && slide < 1);
      section.style.visibility = shown ? "visible" : "hidden";
      section.setAttribute("aria-hidden", String(i !== now));
      if (!shown && Math.abs(i - now) > 1 && rooms[i]) {
        pens[i].canvas.width = 1;
        rooms[i] = null;
      }
      section.style.zIndex = i === now ? "2" : "1";
      section.style.transform =
        i === now && slide < 1
          ? `translate3d(${(1 - v) * 100 * way}%,0,0)`
          : i === before && slide < 1
            ? `translate3d(${-v * 28 * way}%,0,0)`
            : "";
    });
  }
  function marks() {
    root
      .querySelectorAll(".dots i")
      .forEach((dot, i) => dot.classList.toggle("on", i <= now));
    root.querySelector<HTMLButtonElement>("[data-back]")!.disabled = now === 0;
    const next = root.querySelector("[data-next]")!,
      last = now === list.length - 1;
    next.innerHTML = icon(
      last
        ? "M4.2 8.2A6.3 6.3 0 1 1 4 12.4M4 3.8v4.6h4.6"
        : "M7.5 4.5 13 10l-5.5 5.5",
    );
    next.setAttribute("aria-label", last ? "Play again" : "Next");
  }
  function show(i: number, direction = Math.sign(i - now)) {
    if (i < 0 || i >= list.length || i === now) return;
    wake();
    before = now;
    now = i;
    way = direction || 1;
    rooms[i] = null;
    t = still.matches ? 99 : 0;
    life = 0;
    slide = still.matches ? 1 : 0;
    place();
    marks();
    draw(now, t);
    run();
  }
  const stands = (i: number) =>
    Math.max(list[i].scene.ends, ...timed[i].map(({ at }) => at + 0.7)) + 1;
  function wake() {
    if (!nap) return;
    clearTimeout(nap);
    nap = 0;
    const slept = (performance.now() - asleep) / 1000;
    life += slept;
    t += slept;
  }
  const forward = () => show(now + 1),
    back = () => show(now - 1);
  function tick(time: number) {
    frame = 0;
    const step = Math.min(0.05, (time - clock) / 1000 || 0);
    clock = time;
    if (slide < 1) {
      slide = Math.min(1, slide + step / 0.5);
      place();
    }
    if (slide > 0.62) t += step;
    life += step;
    due.at = Infinity;
    draw(now, t);
    if (still.matches || document.hidden) return;
    const rest = slide >= 1 && t > stands(now) ? due.at - life : 0;
    if (rest > 0.05) {
      asleep = performance.now();
      if (rest < Infinity) nap = window.setTimeout(run, rest * 1000 + 1);
    } else run();
  }
  function run() {
    wake();
    if (!frame && !still.matches) {
      clock = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  let from: { x: number; y: number } | null = null,
    swiped = -Infinity;
  root.addEventListener("pointerdown", (e) => {
    from = { x: e.clientX, y: e.clientY };
  });
  root.addEventListener("pointerup", (e) => {
    if (!from) return;
    const x = e.clientX - from.x,
      y = e.clientY - from.y;
    from = null;
    if (Math.abs(x) > 44 && Math.abs(x) > Math.abs(y) * 1.4) {
      swiped = performance.now();
      if (x < 0) forward();
      else back();
    }
  });
  root.addEventListener("click", (e) => {
    if (performance.now() - swiped < 350) return e.preventDefault();
    const button = (e.target as Element).closest("button");
    if ((e.target as Element).closest("a")) return;
    if (button?.hasAttribute("data-next")) {
      if (now === list.length - 1) show(0, 1);
      else forward();
    } else if (button) back();
    else if (
      e.clientX - root.getBoundingClientRect().x <
      root.clientWidth * 0.3
    )
      back();
    else forward();
  });
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const button = (e.target as Element).closest?.("button, a");
    if (
      ["ArrowRight", "PageDown"].includes(e.key) ||
      ([" ", "Enter"].includes(e.key) && !button)
    )
      forward();
    else if (["ArrowLeft", "PageUp"].includes(e.key)) back();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("keydown", key);
  document.addEventListener("visibilitychange", run);
  const size = new ResizeObserver(() => {
    rooms.fill(null);
    place();
    draw(now, t);
  });
  size.observe(root);
  if (still.matches) t = 99;
  place();
  marks();
  draw(0, t);
  run();
}
