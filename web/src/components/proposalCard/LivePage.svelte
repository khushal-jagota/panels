<script lang="ts">
  /** HTML that stands in the text of a proposal or on a page of the page kit, as wide as its place. */
  import type { AnswerFields, AnswerPress } from "../../lib/htmlAnswers";
  import "./card.css";
  import type { Snippet } from "svelte";
  import OpenPageButton from "./OpenPageButton.svelte";
  import SealedFrame from "./SealedFrame.svelte";

  let { address = "", html, read, isClosed, id = address, name, onPage = false, answered = null, file, bar, height, small = false, onreview, onsettled }: {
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
    /** The file of HTML that comes from a read. */
    file?: string;
    /** What stands under the page while the viewer shows it. */
    bar?: Snippet;
    /** The height that it had when it was measured before. */
    height?: number;
    /** It stands among the words of a message, and has nothing more to open. */
    small?: boolean;
    onreview?: (show: boolean) => void;
    onsettled?: (height: number) => void;
  } = $props();
  let frame = $state<SealedFrame>();
  export const pressedAnswer = (): AnswerPress | null => frame?.pressedAnswer() ?? null;
</script>

<div class="sp-card live-page" class:on-page={onPage} class:small data-live-page={id}>
  <section class="sp-part" data-kind="html">
    {#if !small}<div class="sp-label"><span>{name}</span><OpenPageButton name={name || "HTML"} onclick={(event) => frame?.openPage(event)} /></div>{/if}
    <SealedFrame bind:this={frame} {id} {address} {html} {read} {isClosed} answers={answered} title={name} {file} {bar} firstHeight={height} {small} {onreview} {onsettled} part inText scrolls={onPage} />
  </section>
</div>

<style>
  .live-page { display:block; margin:var(--space-3) 0; text-align:left; white-space:normal; }
  .live-page:is(.on-page, .small) { margin:0; }
  .live-page .sp-label { max-width:none; }
  .live-page :global(.sp-html[data-part]) { max-width:none; }
</style>
