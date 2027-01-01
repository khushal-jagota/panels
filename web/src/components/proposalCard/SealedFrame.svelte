<script lang="ts">
  /** HTML of an agent or an author, live on the card and sealed from Regular Staff.
   *  lib/proposalCard/frame.ts says what it can send. */
  import { repeatOnReturn } from "../../lib/repeatedReads";
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
  import { innerHeight as windowHeight } from "svelte/reactivity/window";
  import type { VirtualElement } from "@floating-ui/dom";
  import { appearance } from "../../lib/appearance.svelte";
  import { regularStaffOrigin } from "../../lib/appPreview";
  import { forgetPage, pageTarget, pressOpensPage, type OpenPage } from "../../lib/proposalCard/openPages.svelte";
  import { FRAME_HEIGHT_LIMIT, FRAME_SEAL, SMALL_PAGE_CSS, frameDocument, frameFont, frameLink, frameStart, frameThemeCss, isWholePage, readFrameMessage, type FrameAct, type FramePress } from "../../lib/proposalCard/frame";
  import { frameSays, frameWord } from "../../lib/proposalCard/frameWords";
  import { guessedHeight } from "../../lib/proposalCard/guessedHeight";
  import { keepHeight, lastHeight } from "../../lib/proposalCard/htmlHeights";
  import { queueHtml } from "../../lib/proposalCard/htmlQueue";
  import { CLOSED_PAGE_ADDRESS } from "../../../../server/shared/closedPages.ts";
  import { isClosedPage,pageFilms } from "../../lib/proposalCard/filedHtml";
  import { pageSwipeScroll } from "../../lib/pageMove/pageSwipe";
  import { askOutside } from "../../lib/outsideLink.svelte";
  import { readAnswersMessage, type AnswerFields, type AnswerPress } from "../../lib/htmlAnswers";
  import { sendCardKey } from "../../lib/keyboard/pageBox";
  import { hearAnswers, placeAnswers } from "../../lib/htmlAnswersKept.svelte";
  import { markRunning, stoppedThePage } from "../../lib/proposalCard/runMark";
  import PageMicrophones, { type VoiceBox } from "./PageMicrophones.svelte";
  import { fetchJson } from "../../lib/api";
  import { voiceCaptureSupported } from "../../lib/conversation/voiceCapture";
  import LoadingShape from "../LoadingShape.svelte";
  import { EASE, TIMINGS } from "../../lib/motion/timings";
  import { PICTURE_HEIGHT } from "../../lib/pictureSize";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";

  let { id, heightKey, pictures = 0, address = id, html, title: name, read, isClosed = () => isClosedPage(address), part = false, inText = false, scrolls = false, firstHeight, small = false, onreview, onsettled, instead, onact, onpicture, original, inside, scale = 1, onsay, onstop, answers = null, file = address, bar }: {
    /** Names this HTML. The same HTML always has the same name. For HTML in a part or a text, it is its address. */
    id: string;
    heightKey?: string;
    pictures?: number;
    title: string;
    address?: string;
    /** HTML that is here already. It still waits for its turn. */
    html?: string;
    /** The source of a design, or of HTML that can come later. Other HTML loads from its address. */
    read?: () => Promise<string>;
    /** After the read: the agent that wrote this HTML asks first. */
    isClosed?: () => boolean;
    /** HTML in a part or a text has a limit to its height. A design is the whole card. */
    part?: boolean;
    /** HTML in a text can be a whole page with its own look. */
    inText?: boolean;
    /** Tall HTML scrolls in its own window and never shows whole. A side panel or a bar in it is as tall as the window. */
    scrolls?: boolean;
    /** The place that HTML in a part gets before it ever showed. */
    firstHeight?: number;
    /** It stands in the bubble of a message. */
    small?: boolean;
    onreview?: (show: boolean) => void;
    /** The first height of the running HTML. */
    onsettled?: (height: number) => void;
    /** Shown in place of HTML that cannot run. */
    instead?: Snippet;
    /** A person pressed a button that names an action. `trigger` is its place on the page. */
    onact?: (press: FrameAct, trigger: VirtualElement) => void;
    /** A person pressed a picture of the card in a design. The number is its place in `cardPictures`. */
    onpicture?: (at: number) => void;
    original?: (index: number) => Promise<string> | undefined;
    /** HTML of ours that goes before the HTML of the writer. The page then fills its place and never scrolls. */
    inside?: string;
    /** A page that fills its place gets a larger window at this scale. */
    scale?: number;
    /** What a page that fills its place says, in our own words or in those of its writer. */
    onsay?: (event: MessageEvent, answer: (message: object) => void) => void;
    /** Why the HTML does not run. */
    onstop?: (why: string) => void;
    /** What was sent from the page. Its forms show it and take no other answer. */
    answers?: AnswerFields | null;
    /** The file that the viewer names. Other HTML has none. */
    file?: string;
    /** What stands under the page while the viewer shows it. */
    bar?: Snippet;
  } = $props();
  const title = $derived(name || "HTML");

  /** A part is cut at this height. One that is only a little taller stays whole. */
  const PART_HEIGHT = 640;
  /** Time for the browser to keep the mark before the HTML can stop the page. */
  const MARK_MS = 50;
  const ANSWER_MS = 8000;
  /** A long page needs more time before it can answer. */
  const ANSWER_MS_PER_MB = 1000;
  /** The page has its height when it did not change for this long. */
  const SETTLED_MS = 150;

  let page = $state.raw<string | null>(null);
  let failure = $state<unknown>(null);
  /** Why the HTML does not run. */
  let stopped = $state("");
  let height = $state<number | null>(null);
  let whole = $state(false);
  /** The file viewer shows the page. */
  let full = $state(false);
  let place = $state<HTMLDivElement>();
  let box = $state<HTMLDivElement>();
  let frame = $state<HTMLIFrameElement>();
  let link = $state<HTMLAnchorElement>();
  /** It stays true at the height of the cut, because a page can measure its own window. */
  let tall = $state(false);
  const cut = $derived(part && !scrolls && !whole && tall);
  // Keep the text at one width while a larger measurement travels to the card.
  const fits = $derived(!full && inside === undefined && (height ?? 0) < FRAME_HEIGHT_LIMIT
    && (!scrolls || (height ?? 0) <= Math.min(PART_HEIGHT, (windowHeight.current ?? 0) * 0.7)));
  const themeCss = (theme: "light" | "dark") => frameThemeCss(theme, wholePage, small ? place : undefined)
    + (small ? SMALL_PAGE_CSS : "")
    + (fits ? "@layer regular-staff{html{scrollbar-width:none}}" : "")
    // Cut HTML would take the wheel from the text around it.
    + (cut && !full ? "@layer regular-staff{html{overflow:hidden!important}}" : "");
  /** The place before the page has its height. */
  const expected = untrack(() => {
    if (!part) return (heightKey ? lastHeight(heightKey) : null) ?? (pictures ? PICTURE_HEIGHT + 80 : 120);
    if (small && firstHeight) return firstHeight;
    return lastHeight(id) ?? (firstHeight === undefined ? undefined : Math.min(PART_HEIGHT, firstHeight)) ?? (html === undefined ? PART_HEIGHT : Math.min(PART_HEIGHT, guessedHeight(html, Math.min(760, innerWidth - 32))));
  });
  /** False while the skeleton stands over the page. */
  let shown = $state(untrack(() => inside !== undefined));
  const frameHeight = $derived(!shown ? expected : height === null ? (part ? expected : null) : cut ? PART_HEIGHT : Math.min(height, scrolls ? PART_HEIGHT : FRAME_HEIGHT_LIMIT));
  /** The page is too long for a text, so its frame has the address. */
  let source = $state<string | null>(null);
  /** The page of an agent that asks first runs in a page of the home, which asks for it. */
  let closedPage = $state.raw<{ frameUrl:string; attributes: string; styles: string; inside: string; html: string } | null>(null);
  /** The height of the line over a closed page. */
  let above = $state(0);
  const placed = $derived(page !== null || source !== null || closedPage !== null);

  /** Keep buttons still during a press. A resting pointer must not hold a closed page open. */
  let kept = $state(0);
  let freeing: ReturnType<typeof setTimeout> | undefined;
  /** When a person last pressed in the HTML. */
  let heardAt = -Infinity;
  let answerPress = $state.raw<(AnswerPress & { at: number }) | null>(null);
  const column = () => place?.closest("[data-page-scroll]") ?? place;
  function freeLater(): void {
    clearTimeout(freeing);
    freeing = setTimeout(() => {
      if (full) return;
      if (within(1000, heardAt)) freeLater();
      else kept = 0;
    }, 1000);
  }
  /** Call this before each change that can make the place shorter. */
  function keepPlace(): void {
    if (!place || full || !shown) return;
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

  let wholePage = false;
  /** A page with its own document brings its own margins. */
  let hasMargins = $state(true);
  let gone = false;
  let answered = false;
  /** Says that a person pressed in the frame. The first one is from our own script in the frame,
   *  which runs before the HTML of the writer, so the writer cannot speak through it. */
  let presses = $state.raw<MessagePort | null>(null);
  let voiceBoxes = $state.raw<VoiceBox[]>([]);
  let endRun = () => {};
  /** The page answered or stopped, so the next one can load. */
  let settle = () => {};
  let turn: ReturnType<typeof queueHtml> | undefined;
  function stop(): void {
    keepPlace();
    motion?.cancel();
    endRun();
    endRun = () => {};
    page = source = closedPage = null;
    height = null;
    tall = false;
    shown = inside !== undefined;
    clearTimeout(settling);
    settle();
    answered = false;
    presses?.close();
    presses = null;
    voiceBoxes = [];
  }
  function run(): void {
    keepPlace();
    stopped = "";
    failure = null;
    if (read) void read().then((html) => { if (!gone) return part ? queue(html) : put(html); }).catch(fail);
    else queue(html);
  }
  function queue(html: string | undefined): void {
    turn = queueHtml({ address: html === undefined ? address : `data:text/html,${encodeURIComponent(html)}`, element: () => place, show: put, fail });
    if (full) turn.first();
  }
  function fail(error: unknown): void {
    failure = error;
    repeatOnReturn(error, () => { if (!gone && failure === error) run(); });
  }
  async function put(html: string | null): Promise<void> {
    endRun = markRunning(id);
    await new Promise((resolve) => setTimeout(resolve, MARK_MS));
    if (gone) return;
    const answer = new Promise<void>((resolve) => { settle = resolve; });
    if (html === null) source = new URL(address, regularStaffOrigin()).href;
    else {
      hasMargins = isWholePage(html);
      wholePage = inText && hasMargins;
      const theme = themeCss(appearance.theme);
      const holds = wholePage ? "page" : part || inside !== undefined ? "part" : "design";
      const films = pageFilms(address, html);
      if (isClosed()) closedPage = { frameUrl: films ? CLOSED_PAGE_ADDRESS+"?films="+films.id:CLOSED_PAGE_ADDRESS, ...frameStart(theme, holds), inside: inside ?? "", html };
      else page = frameDocument((inside ?? "") + html, theme, holds, Object.values(films?.urls ?? {}));
    }
    // Without this, HTML that does not answer would run on.
    const wait = setTimeout(() => { if (!answered) { stop(); stopped = "did not answer"; } },
      ANSWER_MS + (html?.length ?? 0) / 1e6 * ANSWER_MS_PER_MB);
    const end = endRun;
    endRun = () => { clearTimeout(wait); end(); };
    return answer;
  }
  let settling: ReturnType<typeof setTimeout> | undefined;
  /** Take the skeleton away once, when the page has its height. */
  function settleHeight(): void {
    if (shown) return;
    clearTimeout(settling);
    if (!part && height !== null) void reveal();
    else settling = setTimeout(() => void reveal(), SETTLED_MS);
  }
  async function reveal(): Promise<void> {
    const before = place?.getBoundingClientRect();
    shown = true;
    if (height !== null) onsettled?.(height);
    await tick();
    settle();
    if (before) fit(before, true);
  }

  let motion: Animation | undefined;
  function fit(before: DOMRect, opening = false): void {
    if (full || !place || !shown) return;
    motion?.cancel();
    motion = undefined;
    const scroller = scrollerOf(place);
    const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
    // The text that the person reads stays where it is.
    const after = place.getBoundingClientRect();
    if (opening ? before.top < top : before.bottom <= top) {
      scroller.scrollTop += after.bottom - before.bottom;
    } else if (before.height !== after.height && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // Resize the space around the page. Changing its viewport on each frame feeds back into its measurements.
      motion = place.animate({ height: [`${before.height}px`, `${after.height}px`], overflow: ["clip", "clip"] },
        { duration: TIMINGS.move.duration * 1000, easing: EASE });
      if (opening) return;
      motion.startTime = document.timeline.currentTime;
      if (after.height < before.height && frame?.matches(":active")) waitForRelease(motion);
    }
    if (!opening) followFrame(place, motion);
  }

  // The enclosing fold must see the final size too, before it resumes its own animation.
  function followFrame(node: HTMLElement, current?: Animation): void {
    node.dataset.fittingFrame = "";
    const clear = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (motion === current) delete node.dataset.fittingFrame;
    }));
    if (current) current.onfinish = current.oncancel = clear;
    else clear();
  }

  // Keep the controls below a pressed page still until the pointer comes up.
  function waitForRelease(held: Animation): void {
    held.pause();
    held.currentTime = 0;
    const release = () => {
      if (gone || held.playState !== "paused") return;
      if (frame?.matches(":active")) requestAnimationFrame(release);
      else held.play();
    };
    requestAnimationFrame(release);
  }
  function scrollerOf(element: HTMLElement): Element {
    for (let one = element.parentElement; one; one = one.parentElement)
      if (one.scrollHeight > one.clientHeight && /auto|scroll/.test(getComputedStyle(one).overflowY)) return one;
    return document.scrollingElement ?? document.documentElement;
  }
  untrack(() => void stoppedThePage(id).then((didStop) => {
    if (gone) return;
    if (didStop) stopped = "did not answer";
    else run();
  }));
  onDestroy(() => { gone = true; presses?.close(); clearTimeout(freeing); clearTimeout(settling); turn?.leave(); endRun(); settle(); });

  $effect(() => { if (stopped || failure) onstop?.(stopped || "did not load"); });
  const say = (message: object) => frame?.contentWindow?.postMessage(message, "*");
  $effect(() => {
    const css = themeCss(appearance.theme);
    untrack(() => say(frameSays("theme", { css })));
  });

  let locked = false;
  const lock = () => say(frameSays("fill", { fields: answers, lock: true }));
  $effect(() => {
    if (answers) lock();
    else if (locked) say(frameSays("fill", { lock: false }));
    locked = answers !== null;
  });

  const answersScope = () => place?.closest<HTMLElement>("[data-answers-scope]")?.dataset.answersScope;
  // Frames of one card mount in the order of the card.
  $effect(() => { const scope = answersScope(); if (scope) untrack(() => placeAnswers(scope, id)); });

  function hear(event: MessageEvent): void {
    if (!frame || event.source !== frame.contentWindow) return;
    if (answers && readAnswersMessage(event.data)) return lock();
    // Only a proposal that waits for a decision has somewhere to send answers.
    const scope = answersScope();
    if (scope && hearAnswers(scope, id, name, event.data, say, closedPage !== null)) return;
    if (closedPage && frameWord(event.data) === "waits") return say(frameSays("page", { ...closedPage }));
    // A closed page ended itself, and the page around it opens it again without its scripts.
    if (closedPage && frameWord(event.data) === "height") above = Number(event.data.top) || 0;
    if (closedPage && frameWord(event.data) === "again") { presses?.close(); presses = null; voiceBoxes = []; return; }
    const message = readFrameMessage(event.data);
    if (!message) return onsay?.(event, say);
    if (message.kind === "start") {
      if (presses || !event.ports[0]) return;
      presses = event.ports[0];
      const port = presses;
      port.onmessage = ({ data }: MessageEvent<FramePress | { original: number } | { edited: true } | { voiceFields: true } | { voiceBoxes: VoiceBox[] }>) => {
        if ("voiceFields" in data) {
          if (voiceCaptureSupported()) void fetchJson<{ configured: boolean }>("/api/conversation/voice-transcriptions")
            .then(({ configured }) => { if (configured && presses === port) port.postMessage({ voiceEnabled: true }); }, () => {});
          return;
        }
        if ("voiceBoxes" in data) { voiceBoxes = data.voiceBoxes; return; }
        // Two presses or two lines of typing can add exactly the same height.
        if ("edited" in data) { onreview?.(false); grownAt = -Infinity; return; }
        if ("original" in data) {
          const index = data.original;
          // A failed enlargement leaves the copy in place.
          if (Number.isSafeInteger(index)) void original?.(index)?.then(src => port.postMessage({ index, src }), () => {});
          return;
        }
        if (data.scroll) { pageSwipeScroll(data.scroll, frame ?? null); return; }
        if (data.close) {
          // The page under the viewer hears no key of the frame.
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          return;
        }
        // It only shows or hides the signs of the keys.
        if (data.hold) {
          const { key, type } = data.hold;
          if ((key === "Meta" || key === "Control") && (type === "keydown" || type === "keyup")) document.body.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }));
          return;
        }
        if (navigator.userActivation?.isActive === false) return;
        if (data.key) { pageKey(data.key); return; }
        if (data.act !== undefined) {
          // On the page of an agent that asks first, each press asks.
          act({ ...data, direct: data.direct && !closedPage, closed: !!closedPage } as FrameAct);
          // It can come from a focus that the HTML took, so it does not say that a person went there.
          if (!data.direct) return;
        }
        // A press counts only if it is newer than the last focus in the page.
        const at = performance.now() - data.age;
        heardAt = at;
        grownAt = -Infinity;
        if (data.review && within(1000, at)) onreview?.(true);
        if (data.answer) answerPress = { ...data.answer, at };
        if (at > backAt) pressedAt = at;
        if (data.picture !== undefined) onpicture?.(data.picture);
        if (data.href !== undefined && data.direct) follow(data.href);
      };
    } else if (message.kind === "ready") {
      answered = true;
      settleHeight();
      void frameFont().then((bytes) => { if (bytes) say(frameSays("font", { bytes })); });
    } else if (message.kind === "field") {
      // The conversation keeps this field above its message box.
      frame.dataset.fieldEnd = String(message.end && message.end + above);
    } else if (inside === undefined) {
      const over = message.height - (frame.clientHeight || expected);
      // A page as high as its own window and a little more would grow with every answer.
      if (part && !full && over > 0 && Math.abs(over - lastOver) <= 1 && within(500, grownAt)) return;
      lastOver = over;
      grownAt = performance.now();
      const before = shown && !full && !kept ? place?.getBoundingClientRect() : undefined;
      height = message.height;
      if (!part && heightKey && !shown) keepHeight(heightKey, height);
      if (!full) tall = height > PART_HEIGHT * 1.25 || (tall && height > PART_HEIGHT);
      if (part && !full) keepHeight(id, tall ? PART_HEIGHT : scrolls ? Math.min(height, PART_HEIGHT) : height);
      if (before) void tick().then(() => fit(before));
      else settleHeight();
    }
  }
  /** A key that the card did not use. A letter goes to the box that the page gives the focus. */
  function pageKey({ key, metaKey, ctrlKey, shiftKey, repeat }: NonNullable<FramePress["key"]>): void {
    sendCardKey(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, ctrlKey, shiftKey, repeat, bubbles: true, cancelable: true })));
    const box = document.activeElement;
    if (key.length === 1 && key !== " " && !metaKey && !ctrlKey && box instanceof HTMLTextAreaElement) document.execCommand("insertText", false, key);
  }
  function act(press: FrameAct): void {
    const pressed = frame;
    if (!pressed || !onact) return;
    const { left, top, width, height } = press.at;
    onact(press, {
      contextElement: pressed,
      getBoundingClientRect: () => {
        const box = pressed.getBoundingClientRect();
        return new DOMRect(box.left + left * scale, box.top + (above + top) * scale, width * scale, height * scale);
      },
    });
  }
  let lastOver = 0;
  let grownAt = -Infinity;
  function follow(href: string): void {
    const home = regularStaffOrigin();
    const target = frameLink(href, home);
    if (!target) return;
    const open = () => {
      if (!link) return;
      if (target.kind === "page" && openInApp) return openInApp(new URL(target.href, location.href));
      link.href = target.href;
      if (target.kind === "outside") link.target = "_blank";
      else link.removeAttribute("target");
      link.click();
    };
    if (closedPage) askOutside(new URL(target.href, home).href, open);
    else open();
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

  /** The answer that a person pressed in the HTML a moment ago. The writer of the HTML cannot say it. */
  export const pressedAnswer = (): AnswerPress | null => (answerPress && within(1000, answerPress.at) ? answerPress : null);

  /** Leads to a page of the app from the viewer. */
  let openInApp: ((url: URL) => void) | null = null;
  const opened: OpenPage = {
    target: untrack(() => pageTarget(file, name)),
    source: () => html,
    enter(slot, open) {
      if (!box) return;
      turn?.first();
      openInApp = open;
      if (place?.offsetHeight) kept = place.offsetHeight;
      motion?.cancel();
      full = true;
      slotSizes?.disconnect();
      shownOver = slot;
      slotSizes = new ResizeObserver(cover);
      slotSizes.observe(slot);
      cover();
    },
    leave(slot) {
      // The next viewer can take the page before the one before it lets go.
      if (shownOver !== slot) return;
      slotSizes?.disconnect();
      shownOver = null;
      full = false;
      openInApp = null;
      box?.removeAttribute("style");
      freeLater();
    },
    refresh() { stop(); run(); },
    get bar() { return bar; },
  };
  let shownOver: HTMLElement | null = null;
  let slotSizes: ResizeObserver | undefined;
  $effect(() => {
    if (!full) return;
    window.addEventListener("page-swipe-origin", cover);
    return () => window.removeEventListener("page-swipe-origin", cover);
  });
  /** The page stays where it is in the document, because Safari loads a frame again when it moves.
   *  app.css hides what is around it. */
  function cover(): void {
    if (!box || !shownOver) return;
    Object.assign(box.style, { position: "fixed", left: "0", top: "0" });
    const to = shownOver.getBoundingClientRect();
    // An element around the page can be the origin of a fixed position.
    const from = box.getBoundingClientRect();
    Object.assign(box.style, { left: `${to.left - from.left}px`, top: `${to.top - from.top}px`, width: `${to.width}px`, height: `${to.height}px` });
  }
  export function openPage(event: MouseEvent): void {
    // A conversation is at rest, without a height, when the viewer shows.
    if (!full && place) kept = place.offsetHeight;
    pressOpensPage(event, opened);
  }
  onDestroy(() => { forgetPage(opened); slotSizes?.disconnect(); });
</script>

<svelte:window onmessage={hear} onblur={onBlur} onfocusin={onFocusin} onfocusout={(event) => { left = { from: event.target as HTMLElement, at: performance.now() }; }}
  onkeydown={(event) => { if (event.key === "Tab" && !event.defaultPrevented) tabbedAt = performance.now(); }} />

<div bind:this={place} class:fills={inside !== undefined} style:min-height={kept ? `${kept}px` : undefined}>
  <div class="sp-html" bind:this={box} data-part={part || undefined} data-scrolls={scrolls || undefined} data-more={cut && !full ? "" : undefined} data-in-viewer={full || undefined} data-has-margins={hasMargins || undefined}>
    {#if stopped || failure}
      <div class="sp-stopped" class:held={part} data-frame-stopped style:min-height={part ? `${expected}px` : undefined}>
      {#if part && (failure || stopped === "did not answer")}
        <p class="sp-note" role="alert"><span>Did not load</span><Button onclick={run}>Try again</Button></p>
      {:else if stopped}
        <p class="sp-note"><span>{part ? "This HTML" : "The design"} {stopped}.</span>
          <Button variant="ghost" onclick={run}>Run it</Button></p>
      {:else}<ErrorLine error={failure} />{/if}
      </div>
    {:else}
      {#if placed}
        <iframe bind:this={frame} class="sp-frame" class:waits={!shown} {title} sandbox={FRAME_SEAL} srcdoc={page ?? undefined} src={closedPage ? closedPage.frameUrl : source ?? undefined}
          onload={() => { if (source) { answered = true; settleHeight(); } }} style:color-scheme={appearance.theme}
          style:height={inside !== undefined ? `${100 / scale}%` : frameHeight === null ? undefined : `${frameHeight}px`}
          style:width={inside !== undefined ? `${100 / scale}%` : undefined} style:transform={scale === 1 ? undefined : `scale(${scale})`}></iframe>
      {/if}
      {#if shown && frame && presses && voiceBoxes.length && !answers}
        {#key presses}<PageMicrophones boxes={voiceBoxes} port={presses} {frame} {above} {scale} />{/key}
      {/if}
      {#if !shown}
        <div class="waiting" class:over={placed} data-html-loading role="img" aria-label={`Loading ${title}`} style:height={`${expected}px`}>
          {#if !small}<LoadingShape {pictures} />{/if}
        </div>
      {/if}
    {/if}
    {#if cut && !full}<button type="button" class="sp-more" onclick={() => { whole = true; pressedAt = performance.now(); frame?.focus({ preventScroll: true }); }}>Show all</button>{/if}
    <!-- svelte-ignore a11y_consider_explicit_label, a11y_missing_attribute -->
    <a bind:this={link} hidden rel="noopener noreferrer"></a>
  </div>
  {#if stopped || failure}{@render instead?.()}{/if}
</div>

<style>
  .fills, .fills > .sp-html { height:100%; }
  .fills .sp-frame { display:block; max-width:none; transform-origin:0 0; }
  .waits { opacity:0; }
  /* Some of the page stays beside the window, so that a person can always scroll past it. */
  .sp-html[data-scrolls]:not([data-in-viewer]) :is(.sp-frame, .waiting, .held) { max-height:70svh; }
  .held { display:grid; place-items:center; border-radius:8px; background:var(--skeleton-block); }
  .waiting.over { position:absolute; inset:0 0 auto; }
  .sp-html[data-in-viewer] .waiting { position:absolute; inset:20px; height:auto !important; }
</style>
