<script lang="ts">
  /** HTML that stands in the text of a proposal or on a page of the page kit, as wide as its place. */
  import type { AnswerFields, AnswerPress } from "../../lib/htmlAnswers";
  import "./card.css";
  import FullScreenButton from "./FullScreenButton.svelte";
  import SealedFrame from "./SealedFrame.svelte";

  let { address = "", html, read, isClosed, id = address, name, onPage = false, answered = null }: {
    address?: string;
    /** HTML that is here already, such as in a chat message. */
    html?: string;
    /** Reads HTML that can come later. */
    read?: () => Promise<string>;
    /** After the read: the agent that wrote this HTML asks first. */
    isClosed?: () => boolean;
    /** Names HTML that has no address of its own. */
    id?: string;
    name: string;
    onPage?: boolean;
    /** What was sent from the page, which then takes no other answer. */
    answered?: AnswerFields | null;
  } = $props();
  let frame = $state<SealedFrame>();
  export const pressedAnswer = (): AnswerPress | null => frame?.pressedAnswer() ?? null;
</script>

<div class="sp-card live-page" class:on-page={onPage} data-live-page={id}>
  <section class="sp-part" data-kind="html">
    <div class="sp-label"><span>{name}</span><FullScreenButton name={name || "HTML"} onclick={() => frame?.openFull()} /></div>
    <SealedFrame bind:this={frame} {id} {address} {html} {read} {isClosed} answers={answered} title={name} part inText scrolls={onPage} />
  </section>
</div>

<style>
  .live-page { display:block; margin:var(--space-3) 0; text-align:left; white-space:normal; }
  .live-page.on-page { margin:0; }
  .live-page .sp-label { max-width:none; }
  .live-page :global(.sp-html[data-part]) { max-width:none; }
</style>
