<script lang="ts">
  import LongListGap from "../LongListGap.svelte";
  import { tick, type Snippet } from "svelte";
  import { floatingPanel, type FloatingPanelPlacement } from "../../lib/floatingPanel";
  import { POP_AWAY } from "../../lib/motion/presence";
  import { popoverIn, popoverOut } from "../../lib/motion/popover";

  export type ListboxPickerItem = {
    value: string;
    name: string;
  };

  export type ListboxPageWindow = {
    offset: number; total: number; rowHeight: number; activeIndex?: number;
    /** The rows here are not the ones last asked for. Those are on their way. */
    pending: boolean;
    onWindow: (index: number) => void;
    onTypeahead: (prefix: string, after: number) => void;
  };

  export type ListboxPickerController = {
    open: (options?: { returnFocus?: HTMLElement | null }) => void;
    readonly expanded: boolean;
    readonly controls: string | undefined;
    close: (returnFocus?: boolean) => void;
    focusList: () => void;
    setActiveValue: (value: string | null) => void;
  };

  let {
    items,
    pageWindow,
    selectedValue,
    disabled = false,
    selectionDisabled = disabled,
    label,
    listLabel = label,
    kind = "compact",
    chevron = "typed",
    drawnTick = false,
    hideTrigger = false,
    below = false,
    align = "left",
    anchor = null,
    attributes = {},
    triggerAttributes = {},
    panelAttributes = {},
    optionAttributes,
    panelBusy = false,
    controller = $bindable(),
    onOpen,
    onClose,
    onChoose,
    onActiveChange,
    triggerContent,
    beforeList,
    optionContent,
    afterList
  }: {
    items: readonly ListboxPickerItem[];
    pageWindow?: ListboxPageWindow;
    selectedValue: string | null;
    disabled?: boolean;
    selectionDisabled?: boolean;
    label: string;
    listLabel?: string;
    kind?: "rail" | "compact";
    chevron?: "typed" | "drawn" | "none";
    drawnTick?: boolean;
    hideTrigger?: boolean;
    below?: boolean;
    align?: "left" | "right";
    anchor?: HTMLElement | null;
    attributes?: Record<string, string | undefined>;
    triggerAttributes?: Record<string, string | undefined>;
    panelAttributes?: Record<string, string | undefined>;
    optionAttributes?: (
      item: ListboxPickerItem,
      active: boolean,
      selected: boolean
    ) => Record<string, string | undefined>;
    panelBusy?: boolean;
    controller?: ListboxPickerController;
    onOpen?: () => void;
    onClose?: () => void;
    onChoose: (value: string) => void;
    onActiveChange?: (value: string | null) => void;
    triggerContent: Snippet<[boolean]>;
    beforeList?: Snippet;
    optionContent: Snippet<[ListboxPickerItem, boolean]>;
    afterList?: Snippet;
  } = $props();

  const listId = $props.id();
  let open = $state(false);
  let activeIndex = $state(0);
  let root = $state<HTMLDivElement | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);
  let list = $state<HTMLDivElement | null>(null);
  let typeahead = "";
  let typeaheadTimer: ReturnType<typeof setTimeout> | undefined;
  let returnFocusWhenEnabled = false;
  // Hover bookkeeping. Plain locals: this must never re-render the list.
  let pointerSpot: { x: number; y: number } | null = null;
  let pointerReallyMoved = false;

  let placement = $derived<FloatingPanelPlacement>(`${below ? "bottom" : "top"}-${align === "right" ? "end" : "start"}`);
  // Values of their own: a check of the rows on each change of `pending` ends a search that is on its way.
  let paged = $derived(pageWindow !== undefined);
  let itemCount = $derived(items.length);
  let itemOffset = $derived(pageWindow?.offset ?? 0);
  let totalItems = $derived(pageWindow?.total ?? items.length);
  let active = $derived(totalItems === 0 ? 0 : Math.min(activeIndex, totalItems - 1));
  let localActive = $derived(active-itemOffset);
  let soughtIndex = $derived(pageWindow?.activeIndex);
  /** A key or a search chose the active row, so it must come into view. Rows that only load must not bring it back. */
  let revealing = false;
  /** Where the picker itself put the list. Its scroll event is not the person's. */
  let placedAt: number | null = null;
  $effect(() => { if (soughtIndex !== undefined) { activeIndex = soughtIndex; reveal(); } });
  function reveal(): void {
    revealing = true;
    void tick().then(() => { if (revealing) revealActive(); });
  }
  function activate(index:number):void {
    activeIndex=index;
    if(pageWindow && (pageWindow.pending || index<itemOffset || index>=itemOffset+items.length)) pageWindow.onWindow(index);
    reveal();
  }
  function askForVisibleRows():void {
    if(!pageWindow || !list || revealing) return;
    const index=Math.max(0,Math.floor(list.scrollTop/pageWindow.rowHeight));
    if(pageWindow.pending || (itemOffset>0 && index-8<itemOffset) || (index+8>=itemOffset+items.length && itemOffset+items.length<totalItems)) pageWindow.onWindow(index);
  }
  function onListScroll():void {
    const own=list?.scrollTop===placedAt;
    placedAt=null;
    if(own) return;
    revealing=false;
    askForVisibleRows();
  }

  $effect(() => {
    onActiveChange?.(open ? items[localActive]?.value ?? null : null);
  });

  function focusList(): void {
    void tick().then(() => list?.focus({ preventScroll: true }));
  }

  function setActiveValue(value: string | null): void {
    const index = value === null ? -1 : items.findIndex((item) => item.value === value);
    activate(itemOffset+Math.max(0, index));
    // A rail switch puts different words in the list. Letters typed at the old one must
    // not join letters typed at the new one, or the match silently finds nothing.
    forgetTypeahead();
    focusList();
  }

  function forgetTypeahead(): void {
    typeahead = "";
    if (typeaheadTimer !== undefined) clearTimeout(typeaheadTimer);
  }

  let returnFocusTo: HTMLElement | null | undefined;
  function close(returnFocus = true): void {
    if (returnFocus) {
      if (returnFocusTo === undefined) (anchor ?? trigger)?.focus();
      else if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
      else if (document.activeElement instanceof HTMLElement && root?.contains(document.activeElement)) document.activeElement.blur();
    }
    returnFocusTo = undefined;
    if (open) onClose?.();
    open = false;
    forgetTypeahead();
  }

  controller = { open: (options) => { returnFocusTo = options?.returnFocus; void openPanel(); }, close, focusList, setActiveValue, get expanded() { return open; }, get controls() { return open ? listId : undefined; } };

  // Hold focus on the picker until its disabled trigger can receive it again.
  $effect.pre(() => {
    if (disabled && open) {
      open = false;
      returnFocusWhenEnabled = true;
      root?.focus();
    }
  });

  $effect(() => {
    if (disabled || !returnFocusWhenEnabled) return;
    const focusRemainsInside = root?.contains(document.activeElement) ?? false;
    returnFocusWhenEnabled = false;
    if (focusRemainsInside) trigger?.focus();
  });

  /* Browsers fire mousemove when a panel reflows under a still pointer, so the capture listener
   * must run first and check whether the pointer moved. */
  $effect(() => {
    function trackPointer(event: MouseEvent): void {
      pointerReallyMoved =
        pointerSpot !== null && (event.clientX !== pointerSpot.x || event.clientY !== pointerSpot.y);
      pointerSpot = { x: event.clientX, y: event.clientY };
    }
    document.addEventListener("mousemove", trackPointer, { capture: true, passive: true });
    return () => document.removeEventListener("mousemove", trackPointer, true);
  });

  /** The press is on the button that it stands at, which closes it with its own click. Safari gives a
   *  pressed button no focus, so there the focus only leaves the list, and that must not close it first. */
  let openerPressed = false;
  $effect(() => {
    if (!open) return;
    openerPressed = false;
    function closeOutside(event: PointerEvent): void {
      if (!(event.target instanceof Node) || root === null) return;
      openerPressed = Boolean(trigger?.contains(event.target) || anchor?.contains(event.target));
      if (!openerPressed && !root.contains(event.target)) close(false);
    }
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  });

  function revealActive(): void {
    const row = list?.querySelector<HTMLElement>("[data-listbox-picker-active]");
    if (!list || !row) return;
    const before = list.scrollTop;
    row.scrollIntoView({ block: "nearest" });
    if (list.scrollTop !== before) placedAt = list.scrollTop;
    revealing = false;
  }
  $effect(() => {
    itemOffset; itemCount;
    if (!paged) { active; revealActive(); return; }
    // The gaps are drawn after the rows. Then the rows can be for a place that the person already left.
    void tick().then(() => { if (revealing) revealActive(); askForVisibleRows(); });
  });

  async function openPanel(): Promise<void> {
    if (disabled) return;
    onOpen?.();
    await tick();
    activeIndex = itemOffset+Math.max(0, items.findIndex((item) => item.value === selectedValue));
    revealing = true;
    open = true;
    await tick();
    list?.focus({ preventScroll: true });
  }

  function choose(value: string): void {
    if (disabled || selectionDisabled) return;
    onChoose(value);
  }

  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    void openPanel();
  }

  function actionButtons(): HTMLButtonElement[] {
    return root === null
      ? []
      : [...root.querySelectorAll<HTMLButtonElement>("[data-listbox-picker-action]:not(:disabled)")];
  }

  function focusAction(index: number): void {
    const actions = actionButtons();
    if (actions.length === 0) return;
    actions[(index + actions.length) % actions.length]?.focus();
  }

  function moveToMatch(key: string): void {
    typeahead += key.toLocaleLowerCase();
    if (typeaheadTimer !== undefined) clearTimeout(typeaheadTimer);
    typeaheadTimer = setTimeout(() => (typeahead = ""), 500);
    if(pageWindow) {
      pageWindow.onTypeahead(typeahead,active);
      void tick().then(() => { if (!pageWindow?.pending) reveal(); });
      return;
    }
    const start = items.length === 0 ? 0 : (active + 1) % items.length;
    for (let offset = 0; offset < items.length; offset += 1) {
      const index = (start + offset) % items.length;
      if (items[index]?.name.toLocaleLowerCase().startsWith(typeahead)) {
        activeIndex = index;
        return;
      }
    }
  }

  function onListKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (totalItems === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : totalItems - 1;
      activate((active + step) % totalItems);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const actions = actionButtons();
      const selectedAction = actions.findIndex((action) => action.getAttribute("aria-pressed") === "true");
      focusAction(selectedAction < 0 ? 0 : selectedAction);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      activate(event.key === "Home" ? 0 : totalItems - 1);
      return;
    }
    if (event.key === " " && pageWindow && typeahead) {
      event.preventDefault(); moveToMatch(" "); return;
    }
    if ((event.key === "Enter" || event.key === " ") && items[localActive] !== undefined) {
      event.preventDefault();
      choose(items[localActive].value);
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      moveToMatch(event.key);
    }
  }

  function onPanelKeydown(event: KeyboardEvent): void {
    const target = event.target;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!(target instanceof HTMLButtonElement) || !target.hasAttribute("data-listbox-picker-action")) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      // Move focus into the surviving list before a rail action removes its own button, or
      // focusout closes the picker.
      list?.focus();
      target.click();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      list?.focus();
      return;
    }
    const actions = actionButtons();
    const index = actions.indexOf(target);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusAction(index + (event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusAction(event.key === "Home" ? 0 : actions.length - 1);
    }
  }
</script>

<div class="listbox-picker" bind:this={root} tabindex="-1" {...attributes}>
  {#if !hideTrigger}
  <button
    type="button"
    class="listbox-picker-trigger"
    class:is-open={open}
    bind:this={trigger}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? listId : undefined}
    aria-label={label}
    {disabled}
    onkeydown={onTriggerKeydown}
    onclick={() => (open ? close() : void openPanel())}
    {...triggerAttributes}
  >
    {@render triggerContent(open)}
    {#if chevron === "drawn"}
      <svg class="listbox-picker-chevron-drawn" viewBox="0 0 24 24" aria-hidden="true">
        {#if open}<path d="M6 15l6-6 6 6" />{:else}<path d="M6 9l6 6 6-6" />{/if}
      </svg>
    {:else if chevron === "typed"}
      <span class="listbox-picker-chevron" aria-hidden="true">{open ? "⌃" : "⌄"}</span>
    {/if}
  </button>
  {/if}

  {#if open}
    <div
      class="listbox-picker-panel popover-panel"
      class:rail={kind === "rail"}
      class:compact={kind === "compact"}
      popover="manual"
      {@attach floatingPanel(anchor ?? trigger, placement, revealActive)}
      in:popoverIn={{ phone: { from: POP_AWAY, timing: "state" } }} out:popoverOut={{ phone: POP_AWAY }}
      aria-busy={panelBusy}
      role="presentation"
      onkeydown={onPanelKeydown}
      onfocusout={(event) => {
        if (openerPressed) return;
        if (!(event.relatedTarget instanceof Node) || !root?.contains(event.relatedTarget) && !anchor?.contains(event.relatedTarget)) close(false);
      }}
      {...panelAttributes}
    >
      {#if beforeList}{@render beforeList()}{/if}
      <div
        class="listbox-picker-list"
        bind:this={list}
        id={listId}
        role="listbox"
        aria-label={listLabel}
        aria-activedescendant={items[localActive] === undefined ? undefined : `${listId}-${active}`}
        tabindex="-1"
        onkeydown={onListKeydown}
        onscroll={onListScroll}
        style:max-height={pageWindow ? '288px' : undefined}
        style:overflow-y={pageWindow ? 'auto' : undefined}
      >
        {#if pageWindow}<LongListGap rows={itemOffset} rowHeight={pageWindow.rowHeight} />{/if}
        {#each items as item, index (item.value)}
          <button
            type="button"
            class="listbox-picker-option"
            class:cursor={index+itemOffset === active}
            class:on={item.value === selectedValue}
            id={`${listId}-${index+itemOffset}`}
            role="option"
            aria-posinset={pageWindow ? index+itemOffset+1 : undefined}
            aria-setsize={pageWindow ? totalItems : undefined}
            style:height={pageWindow ? `${pageWindow.rowHeight}px` : undefined}
            tabindex="-1"
            aria-selected={item.value === selectedValue}
            disabled={selectionDisabled}
            data-listbox-picker-value={item.value}
            data-listbox-picker-active={index+itemOffset === active ? "true" : undefined}
            onmousemove={() => { if (pointerReallyMoved) activeIndex = index+itemOffset; }}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => choose(item.value)}
            {...optionAttributes?.(item, index+itemOffset === active, item.value === selectedValue)}
          >
            {@render optionContent(item, item.value === selectedValue)}
            <span class="listbox-picker-tick" aria-hidden="true">{#if drawnTick}{#if item.value === selectedValue}<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{/if}{:else}{item.value === selectedValue ? "✓" : ""}{/if}</span>
          </button>
        {/each}
        {#if pageWindow}<LongListGap rows={Math.max(0,totalItems-itemOffset-items.length)} rowHeight={pageWindow.rowHeight} />{/if}
      </div>
      {#if afterList}{@render afterList()}{/if}
    </div>
  {/if}
</div>

<style>
  .listbox-picker { display: inline-flex; min-width: 0; }
  .listbox-picker-trigger {
    display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; max-width: 100%;
    background: transparent; border: var(--border-hairline) solid transparent;
    border-radius: var(--radius-pill); color: var(--text-muted); cursor: pointer;
    font-family: var(--font-mono); font-size: var(--type-xs); line-height: 1.2;
    padding: var(--space-1) var(--space-2);
  }
  .listbox-picker-trigger:hover { border-color: var(--border-color); color: var(--text-strong); }
  .listbox-picker-trigger.is-open { background: var(--surface-2); border-color: var(--border-color); color: var(--text-strong); }
  .listbox-picker-trigger:disabled { cursor: default; opacity: .5; }
  .listbox-picker-chevron { color: var(--text-faintest); flex: none; }
  .listbox-picker-chevron-drawn {
    flex: none;
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .listbox-picker-panel {
    background: var(--surface-2); border: var(--border-hairline) solid var(--border-color);
    border-radius: var(--radius-lg); overflow: hidden;
  }
  .listbox-picker-panel.rail {
    display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
    width: 296px; max-width: calc(100vw - var(--space-4) * 2);
  }
  .rail :global(.picker-rail) { min-height: 0; overflow-y: auto; }
  .rail > .listbox-picker-list { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .listbox-picker-panel.compact {
    width: min(148px, calc(100vw - var(--space-4) * 2));
    max-width: calc(100vw - var(--space-4) * 2); padding-block: var(--space-1);
    overflow-y: auto; overscroll-behavior: contain;
  }
  .listbox-picker-list { min-width: 0; padding-block: var(--space-1); outline: none; }
  .compact > .listbox-picker-list { padding-block: 0; }
  .listbox-picker-option {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-3);
    width: 100%; background: transparent; border: 0; color: var(--text-default);
    cursor: pointer; font: inherit; font-size: var(--type-sm); padding: var(--space-2) var(--space-3);
    text-align: left;
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .listbox-picker-option:hover { background-image: var(--interaction-hover); color: var(--text-strong); } }
  .listbox-picker-option.cursor { background: var(--surface-recessed); color: var(--text-strong); }
  .listbox-picker-option.on { color: var(--text-strong); }
  .listbox-picker-tick { flex: none; font-family: var(--font-mono); font-size: var(--type-xs); }
  .listbox-picker-tick:has(svg) { display: grid; place-items: center; width: 14px; min-height: 1em; }
  .listbox-picker-tick svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  :global([data-conversation-composer]) .listbox-picker-panel.compact {
    padding: 6px;
    background: var(--cv-surface);
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
    box-shadow: var(--cv-shadow-float);
  }
  :global([data-conversation-composer]) .compact .listbox-picker-option {
    min-height: 32px;
    gap: var(--cv-s4);
    padding: 6px var(--cv-s3);
    border-radius: var(--cv-r-pill);
    color: var(--cv-inline-code-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    font-weight: var(--cv-weight-label);
    line-height: var(--cv-leading-control);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { :global([data-conversation-composer]) .compact .listbox-picker-option:hover { background: var(--cv-control); background-image: none; color: var(--cv-ink); } }
  :global([data-conversation-composer]) .compact .listbox-picker-option.cursor { background: var(--cv-control); color: var(--cv-ink); }
  :global([data-conversation-composer]) .compact .listbox-picker-option.on { color: var(--cv-ink); }
  :global([data-conversation-composer]) .compact .listbox-picker-list:focus-visible .listbox-picker-option.cursor {
    box-shadow: inset 0 0 0 var(--cv-focus-width) var(--cv-accent);
  }
  :global([data-conversation-composer]) .compact .listbox-picker-tick { color: var(--cv-ink); width: 16px; }
  :global([data-conversation-composer]) .compact .listbox-picker-tick svg { width: 16px; height: 16px; stroke-width: 1.5; }
  [data-conversation-picker-model] > .rail > :global(.picker-rail),
  [data-conversation-picker-model] > .rail > .listbox-picker-list {
    max-height: min(320px, 50dvh);
    overscroll-behavior: contain;
  }
  .listbox-picker-panel.rail[data-conversation-picker-panel] {
    grid-template-columns: max-content minmax(0, 1fr);
    width: max-content;
  }
  .listbox-picker-panel[aria-busy="true"] .listbox-picker-option { cursor: progress; opacity: .55; }
  @media (max-width: 620px) {
    .listbox-picker-panel.rail { width: min(274px, calc(100vw - var(--space-4) * 2)); }
  }
</style>
