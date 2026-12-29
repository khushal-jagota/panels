<script lang="ts">
  /** The final page of Review that The Boss made. It fills the page and never scrolls. The HTML has
   *  no way to act: a press only names an action, and Regular Staff draws the message box over its place. */
  import { onDestroy, untrack, type Snippet } from "svelte";
  import type { ChartBlock } from "../../../../server/shared/pages";
  import type { VirtualElement } from "@floating-ui/dom";
  import type { ReviewPageFacts } from "../../lib/reviewPage/facts";
  import { frameFont, type FrameAct } from "../../lib/proposalCard/frame";
  import { filedHtml, isClosedPage } from "../../lib/proposalCard/filedHtml";
  import { chartPlaces, placesKept, type ChartPlace, type ChartSize } from "../../lib/reviewPage/chartPlaces";
  import { runShortcut } from "../../lib/keyboard/layer.svelte";
  import inside from "../../lib/reviewPage/insidePage.js?raw";
  import SealedFrame from "../proposalCard/SealedFrame.svelte";
  import ReviewPageCharts from "./ReviewPageCharts.svelte";
  import "../proposalCard/card.css";

  let { file, charts, facts, onact, onstop, recipient, message: messageBox }: {
    file: string;
    charts: readonly ChartBlock[];
    facts: ReviewPageFacts;
    onact: (press: FrameAct, trigger: VirtualElement) => void;
    /** Why the page cannot show. `fits` is false when a larger window can help. */
    onstop: (why: string, fits: boolean) => void;
    recipient: Snippet;
    message: Snippet;
  } = $props();

  /** Smaller than this, the words are hard to read. */
  const SMALLEST = 0.8;
  /** The page gets the titles of all cards, so it must not load anything that can carry them away. */
  const POLICY = "default-src data: blob: 'unsafe-inline' 'unsafe-eval'";
  /* Without `break-inside`, WebKit measures with the heights that the rows had before their last change. */
  const INSIDE = `<meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>@layer panels{html,body{height:100%;overflow:hidden}body{display:block}:root{--clear-top:44px}[data-panels=figure]{display:inline-block;min-width:2ch;white-space:nowrap}}html[data-measured],html[data-measured] body{height:auto!important}html[data-measured] body>*{break-inside:avoid!important}</style><script>${inside}<\/script>`;
  type Box = { line: number; left: number; top: number; width: number; height: number; color: string; fontFamily: string; fontSize: string };

  /** Both return buttons stand where a person can press them. */
  let checked = $state(false);
  let height = $state(0);
  let width = $state(0);
  let needed = $state(0);
  let box = $state.raw<Box | null>(null);
  /** What the page needs counts only for the window in which it measured itself. */
  let measured = { window: 0, height: 0 };
  /** A smaller page gives its charts more width, and a wider chart can be lower. So a page with charts
   *  only gets smaller, until the window changes or a long message goes. If not, it could change its size without an end. */
  function fit(window: number, messageWent = false): void {
    if (Math.abs(measured.window - window) > 2) return;
    needed = charts.length && !messageWent ? Math.max(needed, measured.height) : measured.height;
  }
  /** At the smallest scale, a longer text scrolls in this height and leaves the page above it whole. */
  let longest = $state<number | null>(null);
  /** A long message can make the page too tall. The page must not go while somebody writes. */
  const writes = $derived(longest !== null || (!!box && box.height > box.line + 1));
  let messagePlace = $state<HTMLDivElement>();
  function keepPageWhole(): void {
    const text = messagePlace?.querySelector("textarea[data-review-reply]");
    if (!text || !box) return;
    if (longest !== null && text.scrollHeight <= text.clientHeight) { longest = null; return; }
    // An answer to an earlier height of the message would take the same room twice.
    if (scale > SMALLEST || !writes || Math.abs(box.height * scale - written) > 2) return;
    const over = (measured.height - measured.window) * scale;
    if (over > 1) longest = Math.max(text.clientHeight - over, parseFloat(getComputedStyle(text).lineHeight));
  }
  $effect(() => { void width; const now = height; untrack(() => { needed = 0; longest = null; fit(now); }); });
  const fits = $derived(needed > height && height ? height / needed : 1);
  const scale = $derived(writes ? Math.max(fits, SMALLEST) : fits);
  $effect(() => { if (scale < SMALLEST) onstop("is too tall for this window", false); });

  let answer = $state.raw<((message: object) => void) | null>(null);
  let sent = new Map<string, string>();
  $effect(() => {
    if (!answer) return;
    const staff = facts.staff.map(({ face, ...one }) => sent.get(one.id) === face ? one : { ...one, face });
    answer({ panels: "facts", facts: $state.snapshot({ ...facts, staff }) });
    sent = new Map(facts.staff.map(({ id, face }) => [id, face]));
  });
  let recipientHeight = $state(0);
  let written = $state(0);
  $effect(() => { if (written) answer?.({ panels: "message", height: written / scale, above: recipientHeight / scale }); });

  let places = $state.raw<ChartPlace[]>([]);
  let sizes = $state.raw<Record<string, ChartSize>>({});
  let numbers = $state(false);
  /** The words get another width when the font comes. A Mac has it. */
  let hasFont = $state(false);
  let needsFont = $state(true);
  void frameFont().then((bytes) => { needsFont = !!bytes; });
  function onsize(id: string, size: ChartSize): void {
    const known = sizes[id];
    if (known?.width === size.width && known.height === size.height) return;
    sizes = { ...sizes, [id]: size };
    answer?.({ panels: "chart", id, ...size });
  }
  /** The page waits for its charts, so that nothing in it jumps, but never long. */
  const WAIT_MS = 3000;
  let still = $state(untrack(() => !charts.length));
  /** Each answer of the HTML starts this again, so it ends after the last move. */
  const SETTLED_MS = 80;
  $effect(() => {
    if (!answer || !numbers || (needsFont && !hasFont) || !placesKept(places, sizes) || Math.abs(measured.window - height / scale) > 2) return;
    const settled = setTimeout(() => { still = true; }, SETTLED_MS);
    return () => clearTimeout(settled);
  });
  $effect(() => { if (!answer) return; const wait = setTimeout(() => { still = true; }, WAIT_MS); return () => clearTimeout(wait); });

  let keys: MessagePort | null = null;
  onDestroy(() => keys?.close());
  function onsay({ data, ports }: MessageEvent, say: (message: object) => void): void {
    if (data?.panels === "keys" && !keys && ports[0]) {
      keys = ports[0];
      keys.onmessage = ({ data }) => { if (data === "reviewNew" || data === "reviewSkipped") runShortcut(data); };
    } else if (data?.panels === "layout") {
      measured = { window: Number(data.window) || 0, height: Number(data.height) || 0 };
      const messageWent = !!box && data.message?.height < box.height - 1;
      box = data.message;
      places = chartPlaces(data.charts, charts.map(({ id }) => id), width / scale);
      hasFont = data.fonts > 0;
      fit(height / scale, messageWent);
      if (Math.abs(measured.window - height / scale) <= 2) keepPageWhole();
      // A new document in the same frame has no portraits, even when the facts have not changed.
      if (data.first) {
        sent.clear();
        answer = (message) => say(message);
      }
    } else if (data?.panels === "missing" && Array.isArray(data.names)) {
      if (data.names.length) onstop(`does not show ${data.names.join(" and ")}`, false);
      else checked = true;
    }
  }
</script>

<div class="review-page sp-card" data-review-page-state={checked ? "shown" : "loading"} bind:clientHeight={height} bind:clientWidth={width} class:waits={!still}>
  <SealedFrame id={file} title="Final page of Review" read={() => filedHtml(file)} isClosed={() => isClosedPage(file)} inside={INSIDE} {scale} {onact} {onsay} onstop={(why) => onstop(why, true)} />
  {#if charts.length}<ReviewPageCharts {charts} {places} {scale} windowSize={`${width} ${height}`} {onsize} onnumbers={() => { numbers = true; }} />{/if}
  {#if box}
    <div data-review-page-message bind:this={messagePlace} class="message" class:scrolls={longest !== null} style:--longest={`${longest}px`} style:left={`${box.left * scale}px`} style:bottom={`${height - (box.top + box.height) * scale}px`} style:width={`${box.width * scale}px`} style:min-height={`${box.height * scale}px`}
      style:--box-line={`${box.line * scale}px`} style:--box-ink={box.color} style:--box-font={box.fontFamily} style:--box-size={box.fontSize}>
      <div class="recipient" bind:clientHeight={recipientHeight}>{@render recipient()}</div>
      <div bind:clientHeight={written}>{@render messageBox()}</div>
    </div>
  {/if}
</div>

<style>
  /* It covers the place in the top line, and the controls of that line stand over it. */
  .review-page { position:absolute; z-index:2; inset:0; overflow:hidden; background:var(--surface-1); }
  /* A browser slows a frame that nobody can see, and the page would then wait for itself. */
  .waits { opacity:.001; }
  .recipient { position:absolute; bottom:100%; width:100%; display:flex; justify-content:flex-end; }
  .recipient :global(.choice) { margin-bottom:var(--space-1); }
  /* It grows upward, because the bottom of the page is often under the box. */
  .message { position:absolute; display:flex; flex-direction:column; justify-content:flex-end; }
  /* What Panels says about a message stands above the box, so that the text stays on its place. */
  .message :global(:is([data-review-staff-message], .review-reply)) { display:flex; flex-direction:column; margin-top:0; }
  .message :global(:is(.review-chief-error, .review-reply-note)) { order:-1; }
  .message :global(.review-chief-error) { padding:0; }
  .message :global(:is(.review-chief-error, .review-reply-note, .review-sent-line)) { margin:0 0 var(--space-3); border-radius:var(--radius-md); background:var(--surface-1); }
  .message :global(:is(.review-reply-note, .review-sent-line)) { padding:var(--space-2) var(--space-3); }
  .message :global(.chat-box) { justify-content:center; min-height:min(var(--box-line), 56px); background:transparent !important; border-color:transparent !important; box-shadow:none !important; }
  .message :global(:is(.chat-box, textarea, .chat-box .button)) { color:var(--box-ink) !important; }
  .message :global(textarea) { font-family:var(--box-font) !important; font-size:var(--box-size) !important; }
  .message.scrolls :global(textarea[data-review-reply]) { max-height:var(--longest); overflow-y:auto !important; }
  .message :global(textarea::placeholder) { color:color-mix(in srgb, var(--box-ink) 62%, transparent) !important; }
</style>
