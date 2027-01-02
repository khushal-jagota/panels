<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import { contextMenu, pointerAnchor, type MenuPoint } from "../../lib/contextMenu";
  import { floatingPanel } from "../../lib/floatingPanel";
  import { popoverIn, popoverOut } from "../../lib/motion/popover";
  import { foldedActionCount } from "../../lib/stage/topLineFold";
  import { TOP_LINE_GAP_PX, TOP_LINE_NAME_CLEARANCE_PX, TOP_LINE_PLACE_MIN_WIDTH_PX } from "../../lib/stage/config";
  import { shownTopLine, stageTopLineName, windowInactive } from "../../lib/stage/frame.svelte";

  const FOLDED = "data-top-line-folded";
  const ACTION = ":is(button, a[href], summary)";

  let line = $state<HTMLElement | null>(null);
  let content = $state<HTMLElement | null>(null);
  let moreButton = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLElement | null>(null);
  let folded = $state.raw<HTMLElement[]>([]);
  let point = $state<MenuPoint | null>(null);
  let menuOpen = $state(false);
  let { children }: { children?: Snippet } = $props();
  const shown = $derived(children ?? shownTopLine());

  function actions(root: HTMLElement): HTMLElement[] {
    const found = Array.from(root.querySelectorAll<HTMLElement>(`[data-top-line-actions] ${ACTION}`))
      .filter(element => !element.closest("dialog, [data-top-line-place]") && element.getClientRects().length > 0);
    return found.filter(element => !found.some(other => other !== element && other.contains(element)));
  }

  function visibleTitleText(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? "";
    if (!(node instanceof Element)) return "";
    const tag = node.tagName;
    if (tag === "BR") return " ";
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE" || tag === "INPUT" || tag === "TEXTAREA") return "";
    if (node instanceof HTMLElement && (node.hidden || node.style.display === "none" || node.style.visibility === "hidden")) return "";
    let out = "";
    for (const child of node.childNodes) {
      const part = visibleTitleText(child);
      if (part) out += out && (child instanceof Element && (child.tagName === "DIV" || child.tagName === "P" || child.tagName === "LI")) ? ` ${part}` : part;
    }
    return out;
  }

  function label(control: HTMLElement): string {
    return control.getAttribute("aria-label") || control.textContent?.trim() || "Action";
  }

  function fold(): void {
    if (!content || !line || !moreButton) return;
    if (folded.length > 0) {
      for (const element of content.querySelectorAll(`[${FOLDED}]`)) element.removeAttribute(FOLDED);
    }
    const units = actions(content);
    if (units.length === 0) { if (folded.length) folded = []; menuOpen = false; return; }
    const place = content.querySelector<HTMLElement>("[data-top-line-place]");
    const edges = units.map(unit => unit.getBoundingClientRect());
    const widths = edges.map((edge, index) => index === 0 ? edge.width : edge.right - edges[index - 1].right);
    const count = foldedActionCount({
      rowWidth: content.clientWidth,
      contextWidth: place ? place.scrollWidth : 0,
      contextMinWidth: TOP_LINE_PLACE_MIN_WIDTH_PX,
      actionWidths: widths,
      rowGap: place ? TOP_LINE_GAP_PX : 0,
      moreWidth: moreButton.getBoundingClientRect().width + 2
    });
    const next = count ? units.slice(units.length - count) : [];
    for (const unit of next) unit.setAttribute(FOLDED, "");
    if (next.length !== folded.length || next.some((unit, index) => unit !== folded[index])) {
      folded = next;
      menuOpen = false;
    }
  }

  // The fold marks are attributes, which the observer does not watch, so folding never wakes it.
  $effect(() => {
    if (!line || !content) return;
    void shown;
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fold); };
    const sizes = new ResizeObserver(schedule);
    sizes.observe(line);
    const changes = new MutationObserver(schedule);
    changes.observe(content, { childList: true, subtree: true, characterData: true });
    void tick().then(fold);
    return () => { cancelAnimationFrame(frame); sizes.disconnect(); changes.disconnect(); };
  });

  $effect(() => {
    // The workspace line tracks the title even when Review draws its own controls.
    if (children) {
      stageTopLineName.titleGone = false;
      return;
    }
    if (!line) return;
    const panel = line.parentElement;
    if (!panel) return;
    const lineBox = line;
    let title: HTMLElement | null = null;
    let words: MutationObserver | null = null;
    let sight: IntersectionObserver | null = null;
    let frame = 0;
    const readText = () => {
      const text = title ? visibleTitleText(title).replace(/\s+/g, " ").trim() : "";
      if (stageTopLineName.text !== text) stageTopLineName.text = text;
    };
    const follow = () => {
      frame = 0;
      const found = panel.querySelector<HTMLElement>("[data-page-title]:not([data-deck-leaving] *)");
      if (found === title) return;
      words?.disconnect();
      sight?.disconnect();
      title = found;
      readText();
      stageTopLineName.titleGone = false;
      if (!title) return;
      words = new MutationObserver(readText);
      words.observe(title, { childList: true, subtree: true, characterData: true });
      const top = lineBox.offsetHeight + TOP_LINE_NAME_CLEARANCE_PX;
      sight = new IntersectionObserver(([entry]) => {
        const edge = entry.rootBounds?.top ?? 0;
        stageTopLineName.titleGone = !entry.isIntersecting && entry.boundingClientRect.bottom <= edge;
      }, { root: panel, rootMargin: `-${top}px 0px 0px 0px` });
      sight.observe(title);
    };
    const pages = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(follow); });
    pages.observe(panel, { childList: true, subtree: true });
    // Untracked: the effect writes the name, so it must not depend on it.
    untrack(follow);
    return () => {
      cancelAnimationFrame(frame);
      pages.disconnect();
      words?.disconnect();
      sight?.disconnect();
      stageTopLineName.text = "";
      stageTopLineName.titleGone = false;
    };
  });

  function closeMenu(focusButton = false): void {
    menuOpen = false;
    if (focusButton) moreButton?.focus();
  }

  async function toggleMenu(at: MenuPoint | null = null): Promise<void> {
    point = at;
    menuOpen = Boolean(at) || !menuOpen;
    if (!menuOpen) return;
    await tick();
    menu?.querySelector<HTMLElement>("[role='menuitem']:not(:disabled)")?.focus();
  }

  function choose(control: HTMLElement): void {
    // Focus goes back first, so what the action opens can return it here too.
    closeMenu(true);
    control.click();
  }

  function menuKey(event: KeyboardEvent): void {
    if (event.key === "Escape") { event.preventDefault(); closeMenu(true); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(menu?.querySelectorAll<HTMLElement>("[role='menuitem']:not(:disabled)") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }

  function outside(event: PointerEvent): void {
    if (!menuOpen) return;
    const target = event.target as Node;
    if (!menu?.contains(target) && !moreButton?.contains(target)) closeMenu();
  }

  function disabled(control: HTMLElement): boolean {
    return control.matches(":disabled") || control.getAttribute("aria-disabled") === "true";
  }
</script>

<svelte:window onpointerdown={outside} />

<div class="stage-top-line" bind:this={line} data-stage-top-line class:dimmed={windowInactive.current}>
  <div class="stage-top-line-content" bind:this={content}>
    {#if shown}{@render shown()}{/if}
  </div>
  <button bind:this={moreButton} {@attach contextMenu(".stage-top-line-more", (at) => void toggleMenu(at))} type="button" class="button button--ghost stage-top-line-more" class:stage-top-line-more--shown={folded.length > 0}
    aria-label="More actions" aria-haspopup="menu" aria-expanded={menuOpen} tabindex={folded.length > 0 ? 0 : -1} aria-hidden={folded.length > 0 ? undefined : "true"}
    onclick={() => void toggleMenu()}>•••</button>
  {#if menuOpen && folded.length > 0}
    <div class="stage-top-line-menu popover-panel" role="menu" aria-label="More actions" tabindex="-1" bind:this={menu} onkeydown={menuKey} popover="manual" in:popoverIn out:popoverOut {@attach floatingPanel(point ? pointerAnchor(point) : moreButton, point ? "bottom-start" : "bottom-end")}>
      {#each folded as control}
        <button type="button" role="menuitem" class="stage-top-line-menu-item" disabled={disabled(control)} onclick={() => choose(control)}>{label(control)}</button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .stage-top-line { position:absolute; z-index:5; top:0; left:0; right:0; height:var(--stage-card-height); display:flex; align-items:center; gap:2px; padding:0 var(--stage-line-pad-end) 0 var(--stage-line-pad-start); background:var(--surface-1);
    transition:padding-left var(--timing-move-duration) var(--timing-ease); }
  .stage-top-line::after { content:""; position:absolute; left:0; right:0; top:100%; height:var(--stage-line-fade); background:linear-gradient(to bottom, var(--surface-1), transparent); pointer-events:none; }
  :global(.board-workspace-shell--rail-hidden) .stage-top-line { padding-left:calc(var(--stage-chip-width) + var(--space-3)); }
  .stage-top-line-more, .stage-top-line-menu { -webkit-app-region:no-drag; }
  .stage-top-line-content { flex:1 1 auto; min-width:0; height:100%; display:flex; align-items:center; gap:var(--space-1); }
  .stage-top-line-content :global(:is(button, a, input, select, summary, label, [tabindex])) { -webkit-app-region:no-drag; }
  .stage-top-line-more { display:none; flex:none; padding:0 var(--space-2); letter-spacing:1px; }
  .stage-top-line-more--shown { display:inline-flex; }
  .stage-top-line-more:not(.stage-top-line-more--shown) { display:inline-flex; position:absolute; right:0; visibility:hidden; }
  .stage-top-line-menu { min-width:200px; padding:var(--space-1); border-radius:var(--radius-md); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .stage-top-line-menu-item { display:block; width:100%; padding:6px 10px; border:0; border-radius:6px; background:transparent; color:var(--tone-primary); font:inherit; font-size:var(--type-row); text-align:left; cursor:pointer; white-space:nowrap; }
  .stage-top-line-menu-item:focus-visible { background:var(--surface-hover); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .stage-top-line-menu-item:hover:not(:disabled) { background:var(--surface-hover); } }
  .stage-top-line-menu-item:disabled { color:var(--tone-faint); cursor:default; }

  /* The line's two classes lead every rule, so these win over each page's own rules. */
  .stage-top-line .stage-top-line-content > :global(*) { flex:1 1 auto; min-width:0; min-height:0; height:100%; margin-block:0; padding-block:0; display:flex; align-items:center; flex-wrap:nowrap; }
  .stage-top-line .stage-top-line-content :global([data-top-line-place]) { flex:1 1 auto; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; line-height:var(--page-control-height); }
  .stage-top-line .stage-top-line-content :global([data-top-line-actions]) { flex:none; flex-wrap:nowrap; margin-right:0; padding-block:0; }
  .stage-top-line .stage-top-line-content :global([data-top-line-actions] > *) { flex:none; }
  .stage-top-line .stage-top-line-content :global([data-top-line-folded]) { display:none; }
  .stage-top-line :global(.button) { height:var(--page-control-height); }

  .stage-top-line.stage-top-line.dimmed :global(*:not(dialog, dialog *)) { color:var(--tone-faint); }

  @media (prefers-reduced-motion: reduce) { .stage-top-line { transition:none; } }
</style>
