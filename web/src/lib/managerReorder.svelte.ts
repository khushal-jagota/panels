import { flushSync, tick } from "svelte";
import { move, release } from "./motion/engine";
import { mutateJson, withinScreenWait } from "./mutate";
import type { WorkspaceRailItem } from "./workspaceRail";
import { RAIL_TOUCH_HOLD_MS, RAIL_TOUCH_MOVE_TOLERANCE } from "./workspaceRailInteraction";

type Page = { items: WorkspaceRailItem[]; start: number; total: number };
type Placement = { before: string } | { after: string };
type Press = {
  pointer: number; item: WorkspaceRailItem; slot: HTMLElement;
  x: number; y: number; grab: number; touch: boolean; held: boolean;
};

export function managerReorder(
  page: () => Page,
  freeze: (on: boolean) => void,
  dismiss: () => void,
  report: (error: string) => void,
) {
  let preview = $state.raw<{ item: WorkspaceRailItem; index: number } | null>(null);
  // Where the held card goes. The page keeps its order until the drop: a new order lays out every card.
  let place = -1;
  const shifts = new Map<HTMLElement, number>();
  let announcement = $state("");
  let press: Press | null = null;
  let surface: HTMLElement;
  let saving: Promise<unknown> | null = null;
  let lifted = $state(false);
  let suppressClick = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let pointerY = 0;
  let inside = false;
  let last = 0;
  let remainder = 0;
  let origin = 0;

  // Keep the same keyed card mounted even when its original window scrolls out.
  function display(items: WorkspaceRailItem[]) {
    if (!preview) return items;
    const { item, index } = preview;
    const rows = items.filter(row => row.id !== item.id);
    rows.splice(index, 0, items.find(row => row.id === item.id) ?? item);
    return rows;
  }

  const slots = () => [...surface.querySelectorAll<HTMLElement>(".manager-card[data-manager]")].map(card => card.parentElement!);
  function arrange(next: typeof preview, moving?: HTMLElement) {
    const before = new Map(slots().map(slot => [slot, slot.getBoundingClientRect().top]));
    flushSync(() => { preview = next; });
    const affected = slots().filter(slot => slot !== moving && before.has(slot));
    for (const slot of affected) release(slot);
    const offsets = affected.map(slot => before.get(slot)! - slot.getBoundingClientRect().top);
    affected.forEach((slot, i) => {
      const y = offsets[i];
      if (Math.abs(y) > .5) move(slot, { y: 0 }, "move", { from: { y } });
    });
  }

  function position(item: WorkspaceRailItem, index: number) {
    const { items, start, total } = page();
    const original = items.findIndex(row => row.id === item.id);
    const destination = start + index - Number(original < 0 && origin < start);
    announcement = `${item.title}, position ${destination + 1} of ${total}.`;
  }

  // The transport refresh can finish before the sidebar presents the new order.
  // Releasing the preview early moves the link twice and loses keyboard focus.
  let waitForOrder = $state.raw<{ id: string; anchor: string; offset: number; done: () => void } | null>(null);
  $effect(() => {
    const pending = waitForOrder;
    if (!pending) return;
    const { items } = page();
    const index = items.findIndex(row => row.id === pending.id);
    if (index >= 0 && items[index + pending.offset]?.id === pending.anchor) pending.done();
  });

  async function save(item: WorkspaceRailItem, index: number) {
    const { items, start } = page();
    const others = items.filter(row => row.id !== item.id);
    const downward = index > 0 && (origin < start + index || index === others.length);
    const anchor = downward ? others[index - 1] : others[index];
    if (!anchor) { preview = null; return; }
    const body: Placement = downward ? { after: anchor.id } : { before: anchor.id };
    report("");
    position(item, index);
    try {
      saving = mutateJson(`/api/managers/${encodeURIComponent(item.id)}/order`, { method: "PATCH", body })
        .then(() => withinScreenWait(new Promise<void>(done => {
          waitForOrder = { id: item.id, anchor: anchor.id, offset: downward ? -1 : 1, done };
        })));
      await saving;
    } catch (error) {
      announcement = "The Manager order could not be saved.";
      report(error instanceof Error ? error.message : announcement);
    } finally {
      preview = null;
      waitForOrder = null;
      saving = null;
    }
  }

  function heading(event: Event) {
    if (!(event.target instanceof Element) || event.target.closest("button, .worker-row")) return;
    const card = event.target.closest<HTMLElement>(".identity")?.closest<HTMLElement>(".manager-card[data-manager]");
    const item = card && page().items.find(row => row.id === card.dataset.manager);
    if (card && item) return { item, slot: card.parentElement! };
  }

  async function key(event: KeyboardEvent) {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !["ArrowUp","ArrowDown"].includes(event.key)) return;
    if (!heading(event)) return;
    event.preventDefault();
    // A second key can arrive before the first move reaches the screen.
    while (saving) {
      try { await saving; } catch { return; }
      await tick();
      if (document.activeElement !== event.target) return;
    }
    const source = heading(event);
    if (!source || press) return;
    const { items, start } = page();
    const at = items.indexOf(source.item);
    const index = at + (event.key === "ArrowUp" ? -1 : 1);
    if (!items[index]) { position(source.item, at); return; }
    origin = start + at;
    dismiss();
    arrange({ item: source.item, index });
    source.slot.querySelector<HTMLElement>(".item-head")?.focus({ preventScroll: true });
    source.slot.scrollIntoView({ block: "nearest" });
    void save(source.item, index);
  }

  function down(event: PointerEvent) {
    if (!event.isPrimary) { cancel(); return; }
    if (press || saving || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const source = heading(event);
    if (!source || page().total < 2) return;
    const touch = event.pointerType === "touch";
    press = { ...source, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      grab: event.clientY - source.slot.getBoundingClientRect().top, touch, held: false };
    if (touch) timer = setTimeout(() => { if (press) press.held = true; }, RAIL_TOUCH_HOLD_MS);
  }

  function draw() {
    if (!press || !lifted) return;
    const { slot, item, grab } = press;
    const box = surface.getBoundingClientRect();
    const height = slot.offsetHeight;
    const top = pointerY - box.top + surface.scrollTop - grab;
    // Compare with the centers of the other groups with the open gap removed.
    const gap = parseFloat(getComputedStyle(surface).getPropertyValue("--rail-block-gap"));
    const all = slots();
    const from = all.indexOf(slot);
    const rows = all.filter(node => node !== slot);
    let index = 0;
    for (const row of rows) {
      const y = row.offsetTop - (row.offsetTop > slot.offsetTop ? height + gap : 0);
      if (top >= y + (row.offsetHeight + gap) / 2) index++;
    }
    if (inside && place !== index) {
      place = index;
      position(item, index);
    }
    rows.forEach((row, i) => {
      const y = i < from && i >= place ? height + gap : i >= from && i < place ? -height - gap : 0;
      if ((shifts.get(row) ?? 0) === y) return;
      shifts.set(row, y);
      move(row, { y }, "move", { hold: y !== 0 });
    });
    // A translated last card must never extend the scroll range.
    const end = rows.at(-1);
    const limit = place === rows.length && end
      ? Math.max(slot.offsetTop, end.offsetTop + end.offsetHeight - height)
      : surface.scrollTop + box.height - grab;
    const y = Math.max(surface.scrollTop - grab, Math.min(top, limit));
    slot.style.transform = `translateY(${y - slot.offsetTop}px)`;
    slot.toggleAttribute("data-outside", !inside);
  }

  function scroll(time: number) {
    if (!lifted) return;
    const box = surface.getBoundingClientRect();
    const edge = 48;
    const distance = Math.min(pointerY - box.top, box.bottom - pointerY);
    if (inside && distance < edge) {
      const direction = pointerY < box.top + edge ? -1 : 1;
      remainder += direction * Math.min(time - last, 34) * .67 * (1 - distance / edge) ** 1.5;
      if (Math.abs(remainder) >= 1) {
        surface.scrollTop += Math.trunc(remainder);
        remainder %= 1;
        draw();
      }
    }
    last = time;
    frame = requestAnimationFrame(scroll);
  }

  function track(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointer) return;
    if (!lifted) {
      const dx = Math.abs(event.clientX - press.x), dy = Math.abs(event.clientY - press.y);
      const threshold = press.touch ? RAIL_TOUCH_MOVE_TOLERANCE : 6;
      if (Math.hypot(dx, dy) < threshold) return;
      if (dx > dy || (press.touch && !press.held)) { cancel(); return; }
      if (dy < threshold) return;
      const { items, start } = page();
      const index = items.findIndex(item => item.id === press!.item.id);
      if (index < 0 || !press.slot.isConnected) { cancel(); return; }
      origin = start + index;
      lifted = suppressClick = true;
      freeze(true);
      dismiss();
      surface.setPointerCapture(press.pointer);
      surface.setAttribute("data-reordering", "");
      release(press.slot);
      press.slot.setAttribute("data-lifted", "");
      preview = { item: press.item, index };
      place = index;
      last = performance.now();
      remainder = 0;
      frame = requestAnimationFrame(scroll);
    }
    pointerY = event.clientY;
    const box = surface.getBoundingClientRect();
    inside = event.clientX >= box.left && event.clientX < box.right && pointerY >= box.top && pointerY < box.bottom;
    draw();
  }

  function finish(commit: boolean) {
    const current = press;
    press = null;
    clearTimeout(timer);
    if (!current || !lifted) return;
    lifted = false;
    cancelAnimationFrame(frame);
    const { slot, item, pointer } = current;
    if (surface.hasPointerCapture(pointer)) surface.releasePointerCapture(pointer);
    const y = slot.getBoundingClientRect().top;
    slot.removeAttribute("data-lifted");
    slot.removeAttribute("data-outside");
    slot.style.transform = "";
    surface.removeAttribute("data-reordering");
    const index = place;
    if (commit && origin !== page().start + index) {
      arrange({ item, index }, slot);
      move(slot, { y: 0 }, "move", { from: { y: y - slot.getBoundingClientRect().top } });
      void save(item, index);
    } else {
      for (const row of shifts.keys()) move(row, { y: 0 }, "move");
      preview = null;
      announcement = "Move canceled.";
    }
    shifts.clear();
    freeze(false);
  }

  function cancel() { finish(false); }
  function up(event: PointerEvent) {
    if (press?.pointer !== event.pointerId) return;
    if (!lifted) { cancel(); return; }
    track(event);
    const loading = [...surface.querySelectorAll("[data-long-list-gap]")].some(node => {
      const rect = node.getBoundingClientRect();
      return event.clientY >= rect.top && event.clientY < rect.bottom;
    });
    finish(inside && !loading);
  }
  function touch(event: TouchEvent) {
    if (!press?.held) return;
    if (event.touches.length !== 1 || !event.cancelable) { cancel(); return; }
    const point = event.touches[0];
    if (lifted || Math.abs(point.clientY - press.y) > Math.abs(point.clientX - press.x)) event.preventDefault();
  }
  function click(event: MouseEvent) {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function escape(event: KeyboardEvent) {
    if (event.key === "Escape" && press) { event.preventDefault(); cancel(); }
  }
  function wheel(event: WheelEvent) {
    if (lifted) event.preventDefault();
    else cancel();
  }

  function checkOrder(items: WorkspaceRailItem[], start: number, total: number) {
    const current = page();
    const conflict = total !== current.total || items.some((item, i) => {
      const previous = current.items[start + i - current.start];
      return previous && previous.id !== item.id;
    });
    if (conflict) {
      cancel();
      announcement = "Manager order changed. Move canceled.";
    }
  }

  function attach(node: HTMLElement) {
    surface = node;
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("pointerdown", () => { suppressClick = false; }, { signal, capture: true });
    node.addEventListener("pointerdown", down, { signal });
    node.addEventListener("keydown", key, { signal });
    node.addEventListener("touchmove", touch, { signal, passive: false });
    node.addEventListener("lostpointercapture", event => { if (event.target === node && event.pointerId === press?.pointer) cancel(); }, { signal });
    node.addEventListener("wheel", wheel, { signal, passive: false });
    window.addEventListener("pointermove", track, { signal });
    document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); }, { signal });
    window.addEventListener("pointerup", up, { signal });
    window.addEventListener("pointercancel", cancel, { signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("resize", cancel, { signal });
    window.addEventListener("keydown", escape, { signal, capture: true });
    window.addEventListener("click", click, { signal, capture: true });
    return { destroy() { controller.abort(); cancel(); waitForOrder?.done(); } };
  }
  return { attach, display, cancel, checkOrder, get active() { return lifted; }, get announcement() { return announcement; } };
}
