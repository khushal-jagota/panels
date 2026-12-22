<script lang="ts">
  /** HTML of an agent or an author, live on the card and sealed from Panels.
   *  lib/proposalCard/frame.ts says what it can send. */
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
  import { appearance } from "../../lib/appearance.svelte";
  import { panelsOrigin } from "../../lib/appPreview";
  import { registerEscapeCloser } from "../../lib/keyboard/layer.svelte";
  import { FRAME_HEIGHT_LIMIT, FRAME_SEAL, frameDocument, frameFont, frameLink, frameThemeCss, readFrameMessage, type FramePress } from "../../lib/proposalCard/frame";
  import { markRunning, stoppedThePage } from "../../lib/proposalCard/runMark";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";

  let { id, title, read, files = new Set(), part = false, instead }: {
    /** Names this HTML. The same HTML always has the same name. */
    id: string;
    title: string;
    read: () => Promise<string>;
    /** The files that a link in a design can open. */
    files?: ReadonlySet<string>;
    /** HTML in a part has a limit to its height. A design is the whole card. */
    part?: boolean;
    /** Shown in place of HTML that cannot run. */
    instead?: Snippet;
  } = $props();

  /** A part is cut at this height. One that is only a little taller stays whole. */
  const PART_HEIGHT = 640;
  /** Time for the browser to keep the mark before the HTML can stop the page. */
  const MARK_MS = 50;
  const ANSWER_MS = 8000;

  let page = $state.raw<string | null>(null);
  let failure = $state<unknown>(null);
  /** Why the HTML does not run. */
  let stopped = $state("");
  let height = $state<number | null>(null);
  let whole = $state(false);
  let full = $state(false);
  let place = $state<HTMLDivElement>();
  let box = $state<HTMLDivElement>();
  let frame = $state<HTMLIFrameElement>();
  let closeButton = $state<HTMLButtonElement>();
  let link = $state<HTMLAnchorElement>();
  let opener: HTMLElement | null = null;
  const cut = $derived(part && !whole && height !== null && height > PART_HEIGHT * 1.25);

  /** While a person points at the column of the card or has just pressed in the HTML, its place does
   *  not get shorter, so the buttons under it stay where they are. */
  let kept = $state(0);
  let freeing: ReturnType<typeof setTimeout> | undefined;
  /** When a person last pressed in the HTML. */
  let heardAt = -Infinity;
  const column = () => place?.closest("[data-page-scroll]") ?? place;
  // A touch screen has no pointer that rests, and its :hover can come late.
  const pointed = () => matchMedia("(hover: hover)").matches && (column()?.matches(":hover") ?? false);
  function freeLater(): void {
    clearTimeout(freeing);
    freeing = setTimeout(() => {
      if (full || pointed()) return;
      if (within(1000, heardAt)) freeLater();
      else kept = 0;
    }, 1000);
  }
  /** Call this before each change that can make the place shorter. */
  function keepPlace(): void {
    if (!place || full) return;
    kept = place.offsetHeight;
    freeLater();
  }
  $effect(() => {
    const around = column();
    // A touch leaves before its click, so the place waits.
    const free = (event: Event) => { if (!full && (event as PointerEvent).pointerType !== "touch") kept = 0; };
    around?.addEventListener("pointerleave", free);
    return () => around?.removeEventListener("pointerleave", free);
  });

  let gone = false;
  let answered = false;
  /** Says that a person pressed in the frame. The first one is from our own script in the frame,
   *  which runs before the HTML of the writer, so the writer cannot speak through it. */
  let presses: MessagePort | null = null;
  let endRun = () => {};
  function stop(): void {
    keepPlace();
    endRun();
    endRun = () => {};
    page = null;
    height = null;
    answered = false;
    presses?.close();
    presses = null;
  }
  async function run(): Promise<void> {
    keepPlace();
    stopped = "";
    failure = null;
    try {
      const html = await read();
      if (gone) return;
      endRun = markRunning(id);
      await new Promise((resolve) => setTimeout(resolve, MARK_MS));
      if (gone) return;
      page = frameDocument(html, frameThemeCss(appearance.theme), part ? "part" : "design");
      // Without this, HTML that does not answer would run on.
      const wait = setTimeout(() => { if (!answered) { stop(); stopped = "did not answer"; } }, ANSWER_MS);
      const end = endRun;
      endRun = () => { clearTimeout(wait); end(); };
    } catch (error) {
      failure = error;
    }
  }
  untrack(() => void stoppedThePage(id).then((didStop) => {
    if (gone) return;
    if (didStop) stopped = "did not answer";
    else void run();
  }));
  onDestroy(() => { gone = true; clearTimeout(freeing); endRun(); });

  const say = (message: object) => frame?.contentWindow?.postMessage(message, "*");
  $effect(() => {
    const css = frameThemeCss(appearance.theme);
    untrack(() => say({ panels: "theme", css }));
  });

  function hear(event: MessageEvent): void {
    if (!frame || event.source !== frame.contentWindow) return;
    const message = readFrameMessage(event.data);
    if (!message) return;
    if (message.kind === "start") {
      if (presses || !event.ports[0]) return;
      presses = event.ports[0];
      presses.onmessage = ({ data }: MessageEvent<FramePress>) => {
        if (data.close) return closeFull();
        if (navigator.userActivation?.isActive === false) return;
        // A press counts only if it is newer than the last focus in the page.
        const at = performance.now() - data.age;
        heardAt = at;
        if (at > backAt) pressedAt = at;
        if (data.href !== undefined) follow(data.href, data.inPart ? new Set() : files);
      };
    } else if (message.kind === "ready") {
      answered = true;
      void frameFont().then((bytes) => { if (bytes) say({ panels: "font", bytes }); });
    } else {
      keepPlace();
      height = message.height;
    }
  }
  function follow(href: string, files: ReadonlySet<string>): void {
    const target = frameLink(href, { origins: [location.origin, panelsOrigin()], files });
    if (!target || !link) return;
    link.href = target.href;
    if (target.kind === "outside") link.target = "_blank";
    else link.removeAttribute("target");
    link.click();
  }

  /** HTML can take the focus by itself. A person goes there with a press or with Tab. In all other
   *  cases the focus goes back, and HTML that takes it again and again leaves the card. */
  let pressedAt = -Infinity;
  let tabbedAt = -Infinity;
  /** When the focus last came to something of the page. */
  let backAt = -Infinity;
  let left: { from: HTMLElement; at: number } | null = null;
  let taken = 0;
  const within = (ms: number, at: number) => performance.now() - at < ms;
  function onFocusin(event: FocusEvent): void {
    if (event.target === frame) return;
    backAt = performance.now();
    pressedAt = tabbedAt = -Infinity;
  }
  function onBlur(): void {
    if (document.activeElement !== frame || within(1000, tabbedAt)) return;
    const from = left && within(50, left.at) ? left.from : null;
    // A press says so a moment after it moved the focus.
    setTimeout(() => {
      if (!frame || document.activeElement !== frame || within(1000, pressedAt)) return;
      frame.blur();
      from?.focus({ preventScroll: true });
      if (++taken === 5) { taken = 0; stop(); stopped = "took the keyboard"; }
    }, 50);
  }

  let stopEscape = () => {};
  export async function openFull(): Promise<void> {
    if (!box || page === null) return;
    opener = document.activeElement as HTMLElement | null;
    if (place) kept = place.offsetHeight;
    // The top layer, so that no card around it can cut it. The frame does not move in the page.
    box.setAttribute("popover", "manual");
    box.showPopover();
    full = true;
    stopEscape = registerEscapeCloser(() => { closeFull(); return true; });
    await tick();
    closeButton?.focus();
  }
  function closeFull(): void {
    if (!full) return;
    full = false;
    stopEscape();
    box?.hidePopover();
    box?.removeAttribute("popover");
    opener?.focus();
    freeLater();
  }
  onDestroy(() => stopEscape());
  /** The buttons of the card must not act while the HTML covers it. */
  function onKeydown(event: KeyboardEvent): void {
    if (!full || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeFull();
  }
</script>

<svelte:window onmessage={hear} onblur={onBlur} onfocusin={onFocusin} onfocusout={(event) => { left = { from: event.target as HTMLElement, at: performance.now() }; }}
  onkeydown={(event) => { if (event.key === "Tab" && !event.defaultPrevented) tabbedAt = performance.now(); }} />

<div bind:this={place} style:min-height={kept ? `${kept}px` : undefined}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
  <div class="sp-html" bind:this={box} data-part={part || undefined} data-more={cut && !full ? "" : undefined} onkeydown={onKeydown}
    role={full ? "dialog" : undefined} aria-modal={full || undefined} aria-label={full ? title : undefined}>
    {#if full}
      <div class="sp-bar"><span>{title}</span>
        <button bind:this={closeButton} type="button" class="sp-close" aria-label="Close" title="Close" onclick={closeFull}>
          <svg class="sp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
        </button>
      </div>
    {/if}
    {#if stopped || failure}
      <div class="sp-stopped" data-frame-stopped>
      {#if stopped}
        <p class="sp-note"><span>{part ? "This HTML" : "The design"} {stopped}.</span>
          <Button variant="ghost" onclick={() => void run()}>Run it</Button></p>
      {:else}<ErrorLine error={failure} />{/if}
      </div>
    {:else if page !== null}
      <iframe bind:this={frame} class="sp-frame" {title} sandbox={FRAME_SEAL} srcdoc={page} style:color-scheme={appearance.theme}
        style:height={height === null ? undefined : `${cut ? PART_HEIGHT : Math.min(height, FRAME_HEIGHT_LIMIT)}px`}></iframe>
    {:else}<div class="sp-frame"></div>{/if}
    {#if cut && !full}<button type="button" class="sp-more" onclick={() => { whole = true; }}>Show all</button>{/if}
    <!-- svelte-ignore a11y_consider_explicit_label, a11y_missing_attribute -->
    <a bind:this={link} hidden rel="noopener noreferrer"></a>
  </div>
  {#if stopped || failure}{@render instead?.()}{/if}
</div>
