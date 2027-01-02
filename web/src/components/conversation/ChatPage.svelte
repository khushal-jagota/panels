<script lang="ts">
  /** Live HTML in a chat message, drawn as in a proposal. Its answers go to the agent as a message. */
  import { getContext, onDestroy, untrack } from "svelte";
  import { answersKind, chatAnswersOwner, copyAddress, needsCopy, pageName, readCopy, savedAnswers, sentFromHere,
    type ChatAnswersOwner, type ChatPage, type MessagePages, type PageRead } from "../../lib/chatPages/chatPage";
  import { pressedText, type AnswerFields, type AnswerPress } from "../../lib/htmlAnswers";
  import { answersIn, forgetAnswers, moveAnswers, pageAnswers, waitToRead } from "../../lib/htmlAnswersKept.svelte";
  import { programAsksFirst } from "../../lib/markdown/outsidePictures";
  import { isClosedPage } from "../../lib/proposalCard/filedHtml";
  import { revealWork } from "../../lib/review/work";
  import { sendAnswers } from "../../lib/sendAnswers";
  import { offerAnswers } from "../../lib/replyAnswers.svelte";
  import { pageHeight, SMALL_PAGE_HEIGHT } from "../../lib/chatPages/smallPage";
  import Button from "../Button.svelte";
  import PageReply from "../PageReply.svelte";
  import LivePage from "../proposalCard/LivePage.svelte";

  let { page, conversationId, message, file, measuring = false, small = false, onlarge }: {
    /** It stands in the bubble among the words. */
    small?: boolean;
    /** A script made small HTML large. */
    onlarge?: (html: string, height: number) => void;
    /** The same read that determined whether the file fits in the bubble. */
    file?: PageRead;
    /** Reserve the page while the first part arrives, without flashing an Open button. */
    measuring?: boolean;
    page: ChatPage;
    conversationId: string;
    /** The saved message with this page, or null while the agent still writes it. */
    message: MessagePages | null;
  } = $props();
  const answersOwner = getContext<ChatAnswersOwner | undefined>(chatAnswersOwner);
  const owner = $derived(answersOwner?.() ?? null);
  const key = $derived(message && { sequence: message.sequence, place: page.place });
  // The page never changes in place, and a saved message is another component than a growing one.
  /** Whether the agent that wrote the page asks first. The home says it with the copy. Without a copy, one program that asks first is enough. */
  let closed = $state(programAsksFirst() !== false);
  const { address, id } = untrack(() => {
    const copied = key && message!.places.includes(page.place) && (closed || page.html === undefined || needsCopy(page.html));
    const address = copied ? copyAddress(conversationId, key) : undefined;
    return { address, id: page.html === undefined ? address! : pageName(page.html) };
  });
  const growing = `chat:${untrack(() => conversationId)}:growing`;
  const scope = untrack(() => (key ? `chat:${conversationId}:${key.sequence}:${key.place}` : growing));
  if (untrack(() => key)) moveAnswers(growing, scope, id);

  const reads = new AbortController();
  onDestroy(() => reads.abort());
  let source = $state(untrack(() => page.html));
  /** The home said whether the page is closed. */
  let wasRead = $state(false);
  let firstRead = untrack(() => file?.pending);
  async function read(): Promise<string> {
    try {
      const pending = firstRead;
      firstRead = undefined;
      const html = await (pending ?? readCopy(address!, reads.signal));
      closed = isClosedPage(address!);
      wasRead = true;
      return source = html;
    }
    catch (error) {
      if (page.html === undefined || reads.signal.aborted) throw error;
      wasRead = true;
      return page.html;
    }
  }

  const answers = $derived(answersIn(scope, id));
  // The answers of a closed page show before they go to the agent.
  const kind = $derived.by(() => {
    const asked = owner && source !== undefined ? answersKind(source) : null;
    return asked === "press" && closed ? "form" : asked;
  });
  const sent = $derived(owner && key ? sentFromHere(owner, conversationId, key) : null);
  const isSaved = $derived(message?.answered(page.place) ?? false);
  let saved = $state.raw<AnswerFields>([]);
  $effect(() => {
    if (!isSaved || !key) return;
    forgetAnswers(scope);
    void savedAnswers(conversationId, key).then((fields) => { saved = fields; }, () => { /* The page stays locked. */ });
  });
  const answered = $derived(isSaved ? saved : sent);
  /** The answers of a closed page must show before they go, so they stand in the reply box. */
  const hasSend = $derived(small && owner !== null && source !== undefined && answersKind(source) === "form" && !(closed && (wasRead || (key && !address))));

  let reviewing = $state(false);
  function onreview(show: boolean): void {
    if (kind !== "review" || !key || answered) return;
    if (show && closed) waitToRead(scope);
    reviewing = show;
  }
  $effect(() => {
    if (!key || answered || hasSend) return;
    if (kind === "form" || (kind === "review" && reviewing)) {
      return offerAnswers({ conversationId, ...key, scope, page:id,
        ...(reviewing && { closed, dismiss: () => { reviewing = false; } }) });
    }
  });
  $effect(() => {
    const work = message?.review;
    if (!work || !kind || answered || !key) return;
    work.forms.set(scope, { ...key, edited: answers.changed && answers.count > 0 });
    return () => { work.forms.delete(scope); };
  });
  let live = $state<LivePage>();
  let sending = $state(false);
  let sendError = $state<string | null>(null);
  const waits = $derived(kind === "press" && !answered && answers.count > 0);
  /** A press sends one time. After a failed delivery, the page waits for the next press or a retry. */
  let used: AnswerPress | null = null;
  $effect(() => {
    const press = waits ? live?.pressedAnswer() : null;
    const said = pageAnswers(scope, id);
    const text = press && press !== used && said && pressedText({ ...said, title: page.name }, press);
    if (text) untrack(() => {
      if (sending) return;
      used = press;
      void send(text).then(error => { sendError = error; });
    });
  });
  async function send(text: string): Promise<string | null> {
    if (!owner || !key) return null;
    if (message?.preview) { message.preview(text); return null; }
    sending = true;
    const partial = message?.review?.waitsAfter([key], false, key.sequence);
    const error = await sendAnswers(owner, text, { conversationId, sequence: key.sequence, partial,
      page: { ...key, fields: pageAnswers(scope, id)?.fields ?? [] } });
    sending = false;
    return error;
  }

  let box = $state<HTMLElement>();
  // Both the page button and the reply box can send this form.
  let wasOpen = false;
  $effect(() => {
    const work = message?.review;
    if (!work) return;
    if (wasOpen && sent) {
      const card = box?.closest<HTMLElement>("[data-review-card]");
      if (card) requestAnimationFrame(() => { if (work.forms.size) revealWork(card); });
    }
    wasOpen = !answered;
  });
  /** Its place is there before the HTML, so the HTML is measured at the width that it gets. */
  let height = $state<number>();
  let wasMeasured = $state(false);
  $effect(() => {
    if (!box || wasMeasured) return;
    const html = file?.measured ?? page.html;
    if (html !== undefined) height = pageHeight(html, box.clientWidth, small);
    wasMeasured = true;
  });
  function onsettled(height: number): void {
    if (!small || height <= SMALL_PAGE_HEIGHT) return;
    if (source !== undefined) onlarge?.(source, height);
  }
</script>

{#snippet bar()}
  {#if owner && key && (kind === "form" || kind === "review") && !answered}<PageReply {owner} {conversationId} />{/if}
{/snippet}

<div class="chat-page" class:measuring class:small bind:this={box} data-chat-page data-small={small ? "" : undefined} data-answers-scope={owner && kind ? scope : undefined} data-answered={answered ? "" : undefined}>
  <!-- A press sends the answer, and a message that still arrives has nowhere to send it. -->
  <div inert={kind === "press" && !key}>
    {#if wasMeasured}<LivePage bind:this={live} {onreview} {height} {small} {onsettled} {id} {address} html={address ? undefined : page.html} read={address ? read : undefined} isClosed={() => closed} name={page.name} {answered} file={page.html === undefined ? address : undefined} {bar} />{/if}
  </div>
  {#if reviewing && !answered && !answers.text}<p role="status">No answers yet. Add an answer and try again.</p>{/if}
  {#if hasSend}
    <div class="send"><Button variant="primary" disabled={closed || !key || !!answered || sending || !answers.text || answers.waits}
      onclick={() => void send(answers.text).then(error => { sendError = error; })}>Send</Button></div>
  {/if}
  {#if sendError}<p role="alert">{sendError}</p>{/if}
  {#if answered}<span class="sent">Sent</span>{/if}
</div>

<style>
  .chat-page { width:100%; min-width:0; }
  .measuring :global(.sp-label) { visibility:hidden; }
  /* The end of a long form can scroll under the expansion button. Keep
     the height limit, but leave the last row visible and reachable. */
  .chat-page :global(.sp-html[data-more] .sp-frame) { mask:none; }
  .chat-page :global(.sp-more) { position:static; display:block; margin:6px auto 0; transform:none; }
  .send { display:flex; justify-content:flex-end; margin-top:12px; }
  /* As tall as the buttons in the HTML. */
  @media (pointer:coarse) { .send :global(.button) { height:var(--button-main-height); padding-inline:16px; } }
  /* It stands in the gap under the bubble, so nothing moves when it comes. */
  .small .sent { position:absolute; top:calc(100% + var(--sent-drop, 0px)); left:var(--sent-left, 0); font-size:11px; line-height:14px; }
  .sent { color:var(--accent-done); font-size:var(--type-small); }
</style>
