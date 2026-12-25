<script lang="ts">
  /** The final page of Review that The Boss made. It fills the page and never scrolls. The HTML has
   *  no way to act: a press only names an action, and Panels draws the message box over its place. */
  import { onDestroy, type Snippet } from "svelte";
  import type { VirtualElement } from "@floating-ui/dom";
  import type { ReviewPageFacts } from "../../lib/reviewPage/facts";
  import type { FrameAct } from "../../lib/proposalCard/frame";
  import { filedHtml } from "../../lib/proposalCard/filedHtml";
  import { runShortcut } from "../../lib/keyboard/layer.svelte";
  import inside from "../../lib/reviewPage/insidePage.js?raw";
  import SealedFrame from "../proposalCard/SealedFrame.svelte";
  import "../proposalCard/card.css";

  let { file, facts, onact, onstop, message: messageBox }: {
    file: string;
    facts: ReviewPageFacts;
    onact: (press: FrameAct, trigger: VirtualElement) => void;
    /** Why the page cannot show. `fits` is false when a larger window can help. */
    onstop: (why: string, fits: boolean) => void;
    message: Snippet;
  } = $props();

  /** Smaller than this, the words are hard to read. */
  const SMALLEST = 0.8;
  /** The page gets the titles of all cards, so it must not load anything that can carry them away. */
  const POLICY = "default-src data: blob: 'unsafe-inline' 'unsafe-eval'";
  const INSIDE = `<meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>@layer panels{html,body{height:100%;overflow:hidden}body{display:block}:root{--clear-top:44px}}html[data-measured],html[data-measured] body{height:auto!important}</style><script>${inside}<\/script>`;
  type Box = { line: number; left: number; top: number; width: number; height: number; color: string; fontFamily: string; fontSize: string };

  /** Both return buttons stand where a person can press them. */
  let checked = $state(false);
  let height = $state(0);
  let needed = $state(0);
  let box = $state.raw<Box | null>(null);
  /** What the page needs counts only for the window in which it measured itself. */
  let measured = { window: 0, height: 0 };
  function fit(window: number): void { if (Math.abs(measured.window - window) <= 2) needed = measured.height; }
  $effect(() => { needed = 0; fit(height); });
  /** A long message can make the page too tall. The page must not go while somebody writes. */
  const writes = $derived(!!box && box.height > box.line + 1);
  const fits = $derived(needed > height && height ? height / needed : 1);
  const scale = $derived(writes ? Math.max(fits, SMALLEST) : fits);
  $effect(() => { if (scale < SMALLEST) onstop("is too tall for this window", false); });

  let answer = $state.raw<((message: object) => void) | null>(null);
  $effect(() => answer?.({ panels: "facts", facts: $state.snapshot(facts) }));
  let written = $state(0);
  $effect(() => { if (written) answer?.({ panels: "message", height: written / scale }); });

  let keys: MessagePort | null = null;
  onDestroy(() => keys?.close());
  function onsay({ data, ports }: MessageEvent, say: (message: object) => void): void {
    if (data?.panels === "keys" && !keys && ports[0]) {
      keys = ports[0];
      keys.onmessage = ({ data }) => { if (data === "reviewNew" || data === "reviewSkipped") runShortcut(data); };
    } else if (data?.panels === "layout") {
      measured = { window: Number(data.window) || 0, height: Number(data.height) || 0 };
      box = data.message;
      fit(height / scale);
      answer ??= say;
    } else if (data?.panels === "missing" && Array.isArray(data.names)) {
      if (data.names.length) onstop(`does not show ${data.names.join(" and ")}`, false);
      else checked = true;
    }
  }
</script>

<div class="review-page sp-card" data-review-page-state={checked ? "shown" : "loading"} bind:clientHeight={height}>
  <SealedFrame id={file} title="Final page of Review" read={() => filedHtml(file)} inside={INSIDE} {scale} {onact} {onsay} onstop={(why) => onstop(why, true)} />
  {#if box}
    <div class="message" style:left={`${box.left * scale}px`} style:bottom={`${height - (box.top + box.height) * scale}px`} style:width={`${box.width * scale}px`} style:min-height={`${box.height * scale}px`}
      style:--box-line={`${box.line * scale}px`} style:--box-ink={box.color} style:--box-font={box.fontFamily} style:--box-size={box.fontSize}><div bind:clientHeight={written}>{@render messageBox()}</div></div>
  {/if}
</div>

<style>
  /* It covers the place in the top line, and the controls of that line stand over it. */
  .review-page { position:absolute; z-index:2; inset:0; overflow:hidden; background:var(--surface-1); }
  /* It grows upward, because the bottom of the page is often under the box. */
  .message { position:absolute; display:flex; flex-direction:column; justify-content:flex-end; }
  /* What Panels says about a message stands above the box, so that the text stays on its place. */
  .message :global(:is([data-review-staff-message], .review-reply)) { display:flex; flex-direction:column; margin-top:0; }
  .message :global(:is(.review-chief-error, .review-reply-note)) { order:-1; }
  .message :global(.review-chief-error) { padding:0; }
  .message :global(:is(.review-chief-error, .review-reply-note, .review-sent-line)) { margin:0 0 var(--space-3); border-radius:var(--radius-md); background:var(--surface-1); }
  .message :global(:is(.review-reply-note, .review-sent-line)) { padding:var(--space-2) var(--space-3); }
  .message :global(.chat-box) { justify-content:center; min-height:min(var(--box-line), 56px); background:transparent !important; border-color:transparent !important; box-shadow:none !important; }
  .message :global(:is(.chat-box, textarea, .button, .choice)) { color:var(--box-ink) !important; }
  .message :global(textarea) { font-family:var(--box-font) !important; font-size:var(--box-size) !important; }
  .message :global(textarea::placeholder) { color:color-mix(in srgb, var(--box-ink) 62%, transparent) !important; }
</style>
