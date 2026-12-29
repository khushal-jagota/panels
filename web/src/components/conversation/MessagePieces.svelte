<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { messageMedia, readLinkedMedia, type MessageMedia as LinkedMediaOfMessage } from "../../lib/chatMediaPreview";
  import { messageArrival, PART_LANDING_STEP_MS, type MessageArrival } from "../../lib/conversation/messageArrival";
  import { keepUnchangedParts, messageParts, type DrawnPiece, type MessagePart, type WordsPart } from "../../lib/conversation/messageParts";
  import type { LinkedMedia } from "../../lib/conversation/view/contracts";
  import { conversationTextPresentations, TextPresentationRegistry } from "../../lib/conversation/view/textPresentation";
  import { pictureOfLink } from "../../lib/pictureText";
  import AnswersTile from "../AnswersTile.svelte";
  import { sentAnswers } from "../../lib/htmlAnswers";
  import MarkdownBlock from "../MarkdownBlock.svelte";
  import { messagePages, type MessagePages, type MessagePagesOf } from "../../lib/chatPages/chatPage";
  import ChatPage from "./ChatPage.svelte";
  import ChatPageComing from "./ChatPageComing.svelte";
  import MessageCard from "./MessageCard.svelte";
  import PictureStrip from "../PictureStrip.svelte";

  let { content, conversationId, presentationRowKey = null, bubble = false, growing = false, footer, backdrops, pages: givenPages }: {
    /** The live pages of a message that no conversation row holds. */
    pages?: MessagePages;
    presentationRowKey?: string | null;
    /** The User's own message: its words have the User's bubble, and its attachments stand above them. */
    bubble?: boolean;
    /** The text is still arriving. */
    growing?: boolean;
    footer?: Snippet;
    content: readonly DrawnPiece[];
    backdrops?: ReadonlyMap<number, string>;
    /** Which conversation's files these pieces name. A file is fetched under the
     *  conversation that kept it, so a piece can never reach another one's. */
    conversationId: string;
  } = $props();

  const linkedMedia = getContext<LinkedMediaOfMessage | undefined>(messageMedia);
  /** Outside a conversation nothing says what a linked file is, so this component asks the server. */
  function askForLinks(): (path: string) => LinkedMedia[string] | undefined {
    const found = new SvelteMap<string, LinkedMedia[string]>();
    const asked = new Set<string>();
    const unread: string[] = [];
    const reads = new AbortController();
    $effect(() => {
      parts;
      for (const path of unread.splice(0)) {
        void readLinkedMedia(path, reads.signal).catch(() => null).then(file => { if (!reads.signal.aborted) found.set(path, file); });
      }
    });
    $effect(() => () => reads.abort());
    return path => {
      if (!asked.has(path)) { asked.add(path); unread.push(path); }
      return found.get(path);
    };
  }
  const linkedFile = linkedMedia ? (path: string) => linkedMedia()?.[path] ?? null : askForLinks();
  const rowPages = getContext<MessagePagesOf | undefined>(messagePages);
  const pages = $derived(bubble || growing ? null : givenPages ?? rowPages?.() ?? null);
  const kept = $derived(growing ? [] : pages?.places);
  let drawn: MessagePart[] = [];
  const parts = $derived.by(() => drawn = keepUnchangedParts(drawn,
    messageParts(content, { conversationId, links: linkedFile, attachmentsFirst: bubble, growing, pages: kept && { kept } })));

  const lastWords = $derived(parts.findLast(part => part.part === "words"));
  const pictures = $derived(parts.find(part => part.part === "media")?.items ?? []);
  let strip = $state<PictureStrip>();
  function press(event: MouseEvent): void {
    const index = pictureOfLink(event, pictures);
    if (index < 0 || pictures[index]!.sending) return;
    event.preventDefault();
    event.stopPropagation();
    strip?.open(index, (event.target as Element).closest("a"));
  }

  const presentations = getContext<TextPresentationRegistry | undefined>(conversationTextPresentations);
  const arrival = getContext<MessageArrival | undefined>(messageArrival);
  // Read once: a message lands when it is first drawn, and never again.
  // svelte-ignore state_referenced_locally
  const lands = presentationRowKey !== null && (arrival?.take(presentationRowKey) ?? false);
</script>

{#snippet words(part: WordsPart)}
  {#each part.texts as { at, text } (at)}
    {@const shown = bubble ? sentAnswers(text) : {words:text, tiles:[]}}
    {#if shown.tiles.length}<div class="sent-answers">{#each shown.tiles as tile}<AnswersTile going={[tile]}/>{/each}</div>{/if}
    {#if shown.words}<MarkdownBlock text={shown.words} message registerPresentation={presentationRowKey !== null && presentations ? (host, presentation) => presentations.register(presentationRowKey!, at, host, presentation) : undefined} />{/if}
  {/each}
{/snippet}

{#snippet media()}
  {#if pictures.length}
    <div class="message-part message-pictures" data-message-part="media" style:--part-delay={lands ? `${(parts.length - 1) * PART_LANDING_STEP_MS}ms` : undefined}>
      <PictureStrip bind:this={strip} items={pictures} {backdrops} />
    </div>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="message-parts" onclickcapture={press} class:is-own={bubble} class:lands data-message-parts>
  {#if bubble}{@render media()}{/if}
  <!-- The strip stands outside the list, so words that arrive do not draw its pictures again. -->
  {#each parts.filter(part => part.part !== "media") as part, index (index)}
    {#if part.part !== "unfinished"}
      <div class="message-part" style:--part-delay={lands ? `${index * PART_LANDING_STEP_MS}ms` : undefined}
        class:message-words={part.part === "words"} class:c2-bubble={bubble && part.part === "words"} data-message-part={part.part}
        data-conversation-bubble={bubble && part.part === "words" ? "" : undefined}>
        {#if part.part === "words"}{@render words(part)}{#if footer && part === lastWords}{@render footer()}{/if}
        {:else if part.part === "page" && growing && part.page.html === undefined}<ChatPageComing name={part.page.name} isTall />
        {:else if part.part === "page"}<ChatPage page={part.page} {conversationId} message={pages} />
        {:else if part.part === "coming"}<ChatPageComing />
        {:else if part.part === "card"}<MessageCard card={part.card} />
        {:else}<span data-message-upload-reference>Attached file</span>{/if}
      </div>
    {/if}
  {/each}
  {#if !bubble}{@render media()}{/if}
  {#if footer && !lastWords}
    <div class="message-part message-words c2-bubble" data-conversation-bubble>{@render footer()}</div>
  {/if}
</div>

<style>
  .message-parts {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--msg-part-gap);
    width: 100%;
    min-width: 0;
  }
  .message-parts.is-own { align-items: flex-end; }
  .message-part { min-width: 0; max-width: 100%; }
  .message-part:not(.message-words) { display: flex; width: 100%; }
  .is-own > .message-part:not(.message-words) { justify-content: flex-end; }
  .is-own :global(.picture-track > :first-child) { margin-left: auto; }
  .message-words:not(.c2-bubble) { width: 100%; }
  .sent-answers { display:flex; flex-wrap:wrap; gap:var(--space-2); }
  .sent-answers:not(:last-child) { margin-bottom:var(--space-2); }
  .c2-bubble {
    background: var(--cv-bubble);
    color: var(--cv-t2);
    border-radius: var(--msg-radius);
    padding: 12px 16px;
    font-family: var(--cv-font);
    font-size: var(--cv-type-prose);
    line-height: var(--cv-leading-prose);
    overflow-wrap: anywhere;
  }
  .c2-bubble :global(.markdown) { color: inherit; }
  .lands > .message-part { animation: message-part-lands var(--timing-move-duration) var(--timing-ease) var(--part-delay) backwards; }
  /* In Focus the whole message already slides in (focusMotion.ts), with its first part. */
  :global([data-conversation-lens="focus"]) .lands > .message-part:first-child { animation: none; }
  @keyframes message-part-lands { from { opacity: 0; transform: translateY(8px); } }
  @media (prefers-reduced-motion: reduce) { .lands > .message-part { animation: none; } }
</style>
