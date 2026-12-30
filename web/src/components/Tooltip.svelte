<script lang="ts">
  /** The one tooltip: a control's name, and its key when it has one. It serves every control with a
   *  `title`, in place of the browser's own box, and every control with `shortcutAttributes`
   *  (lib/keyboard/shortcuts.ts). It shows after the pointer rests on the control, moves to the next
   *  control at once, and leaves on a press or a key. A screen without a mouse has none. */
  import { onMount, tick } from "svelte";
  import { closePopover, openTooltip, moveRailPopover, settlePopover } from "../lib/motion/popover";
  import { linkHover } from "../lib/linkHover.svelte";
  import { TOOLTIP_DELAY_MS } from "../lib/stage/config";
  import { holdTitle, placeTooltip, TOOLTIP_CONTROL, tooltipWords, type TooltipWords } from "../lib/tooltip";

  /** The next control shows its tooltip at once for this long after the last one went. */
  const SWITCH_GRACE_MS = 200;

  let tip = $state<HTMLElement | null>(null);
  let words = $state<TooltipWords | null>(null);
  let over: { control: HTMLElement; title: ReturnType<typeof holdTitle> } | null = null;
  let shown = false;
  let lastRail: Element | null = null;
  let hiddenAt = -Infinity;
  let pointerX = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;

  function hide(): void {
    clearTimeout(timer);
    if (!shown || !tip) return;
    shown = false;
    hiddenAt = performance.now();
    const node = tip;
    closing = setTimeout(() => node.hidePopover(), closePopover(node));
  }
  function leave(): void {
    hide();
    over?.title.release();
    over = null;
  }

  async function show(): Promise<void> {
    const control = over?.control;
    if (!control?.isConnected || !tip) return;
    const next = tooltipWords(control, over!.title.text());
    // One thing shows one box, so a thing with its own preview has no tooltip, on it or inside it. It says
    // so with `data-has-preview`, or it is a link. An open popover speaks only through what is in it.
    const panel = control.closest<HTMLElement>(".popover-panel:not(.rail-hover-panel)");
    // Beside a menu, so that it covers no row. In any other popover it stands at its control.
    const menu = panel?.matches('[role="menu"], .listbox-picker-panel') ? panel : null;
    const open = document.querySelector(".popover-panel:popover-open:not(.rail-hover-panel, .link-hover)");
    if (!next || control.closest("[data-has-preview]") || (linkHover.link && !control.closest("[data-link-hover]")) || (open && !panel)) return hide();
    const moves = !shown && performance.now() - hiddenAt >= SWITCH_GRACE_MS;
    clearTimeout(closing);
    const rail = control.closest(".workspace-rail");
    const previous = !moves && rail && rail === lastRail && tip.matches(":popover-open") ? tip.getBoundingClientRect() : null;
    lastRail = rail;
    words = next;
    await tick();
    if (over?.control !== control) return;
    settlePopover(tip);
    // Shown again, it stands in front of a menu that opened after it.
    if (tip.matches(":popover-open")) tip.hidePopover();
    tip.showPopover();
    // Lines are balanced inside the widest box, so the box closes up around them.
    tip.style.width = "";
    if (!next.keys) {
      const lines = document.createRange();
      // The words, not the box that holds them, which is as wide as it can be.
      lines.selectNodeContents(tip.firstElementChild!);
      const style = getComputedStyle(tip);
      tip.style.width = `${Math.ceil(lines.getBoundingClientRect().width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight))}px`;
    }
    const place = placeTooltip(control.getBoundingClientRect(), menu?.getBoundingClientRect() ?? null,
      { width: tip.offsetWidth, height: tip.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, pointerX);
    tip.style.left = `${place.left}px`;
    tip.style.top = `${place.top}px`;
    shown = true;
    if (moves) openTooltip(tip, place.side);
    else if (previous) moveRailPopover(tip, previous, tip.getBoundingClientRect());
  }

  onMount(() => {
    if (!window.matchMedia("(hover:hover) and (pointer:fine)").matches) return;
    function enter(event: PointerEvent): void {
      if (event.pointerType === "touch") return;
      pointerX = event.clientX;
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>(TOOLTIP_CONTROL) : null;
      if (control === (over?.control ?? null)) return;
      const switching = shown || performance.now() - hiddenAt < SWITCH_GRACE_MS;
      clearTimeout(timer);
      over?.title.release();
      over = control && { control, title: holdTitle(control, () => { if (shown) void show(); }) };
      if (!control) hide();
      else if (switching) void show();
      else timer = setTimeout(() => void show(), TOOLTIP_DELAY_MS);
    }
    // A cut name has no other way to be read whole with the keyboard.
    function focus(event: FocusEvent): void {
      const control = event.target instanceof Element && event.target.matches(":focus-visible") ? event.target.closest<HTMLElement>("[data-cut-name][title]") : null;
      if (!control || control === over?.control) return;
      leave();
      const box = control.getBoundingClientRect();
      pointerX = box.left + box.width / 2;
      over = { control, title: holdTitle(control, () => { if (shown) void show(); }) };
      timer = setTimeout(() => void show(), TOOLTIP_DELAY_MS);
    }
    function blur(event: FocusEvent): void { if (over && event.target === over.control) leave(); }
    // A press ends it here, and nothing shows at once after it.
    function press(): void { hide(); hiddenAt = -Infinity; }
    function scroll(event: Event): void { if (shown && over && (event.target as Node).contains(over.control)) press(); }
    document.addEventListener("pointerover", enter);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.documentElement.addEventListener("pointerleave", leave);
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", press, true);
    window.addEventListener("scroll", scroll, { capture: true, passive: true });
    window.addEventListener("blur", leave);
    return () => {
      leave();
      clearTimeout(closing);
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.documentElement.removeEventListener("pointerleave", leave);
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", press, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("blur", leave);
    };
  });
</script>

<div class="tooltip" popover="manual" bind:this={tip} aria-hidden="true" data-tooltip><span class:long={!words?.keys}>{words?.label}</span>{#if words?.keys}<kbd>{words.keys}</kbd>{/if}</div>

<style>
  .tooltip { position:fixed; inset:auto; box-sizing:border-box; width:max-content; max-width:min(var(--tooltip-width), calc(100vw - 16px)); margin:0; padding:4px 8px; border:0; border-radius:var(--tooltip-radius); background:var(--popover-fill); box-shadow:var(--tooltip-shadow);
    color:var(--tone-primary); font:var(--weight-small) var(--type-small)/18px var(--font-ui); text-align:start; text-wrap:balance; white-space:pre-line; overflow-wrap:anywhere; overflow:hidden; pointer-events:none; }
  /* A title can hold a whole command. Six lines are enough to know it by. */
  .long { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:6; line-clamp:6; overflow:hidden; }
  .tooltip:has(kbd) { padding-right:4px; }
  kbd { display:inline-block; margin-left:8px; padding:0 6px; border-radius:var(--radius-sm); background:var(--popover-well); color:var(--tone-secondary); font:inherit; white-space:nowrap; }
</style>
