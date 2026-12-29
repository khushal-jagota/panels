<script lang="ts">
  /** Live HTML in a chat message, drawn as in a proposal. Its answers go to the agent as a message. */
  import { getContext, onDestroy, untrack } from "svelte";
  import { answersKind, chatAnswersOwner, copyAddress, needsCopy, pageName, readCopy, savedAnswers, sentFromHere,
    type ChatAnswersOwner, type ChatPage, type MessagePages } from "../../lib/chatPages/chatPage";
  import { pressedText, type AnswerFields, type AnswerPress } from "../../lib/htmlAnswers";
  import { answersIn, forgetAnswers, moveAnswers, pageAnswers } from "../../lib/htmlAnswersKept.svelte";
  import { programAsksFirst } from "../../lib/markdown/outsidePictures";
  import { isClosedPage } from "../../lib/proposalCard/filedHtml";
  import { sendAnswers } from "../../lib/sendAnswers";
  import { offerAnswers } from "../../lib/replyAnswers.svelte";
  import PageReply from "../PageReply.svelte";
  import LivePage from "../proposalCard/LivePage.svelte";

  let { page, conversationId, message }: {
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
  async function read(): Promise<string> {
    try {
      const html = await readCopy(address!, reads.signal);
      closed = isClosedPage(address!);
      return source = html;
    }
    catch (error) {
      if (page.html === undefined || reads.signal.aborted) throw error;
      return page.html;
    }
  }

  const answers = $derived(answersIn(scope, id));
  // The answers of a closed page show before they go to the agent.
  const kind = $derived.by(() => {
    const asked = owner && source !== undefined ? answersKind(source) : null;
    return asked && closed ? "form" : asked;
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

  $effect(() => {
    if (key && kind === "form" && !answered) return offerAnswers({ conversationId, ...key, scope, page:id });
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
    sending = true;
    const error = await sendAnswers(owner, text, { conversationId, sequence: key.sequence, page: { ...key, fields: pageAnswers(scope, id)?.fields ?? [] } });
    sending = false;
    return error;
  }
</script>

{#snippet bar()}
  {#if owner && key && kind === "form" && !answered}<PageReply {owner} {conversationId} />{/if}
{/snippet}

<div class="chat-page" data-chat-page data-answers-scope={owner && kind ? scope : undefined} data-answered={answered ? "" : undefined}>
  <!-- A press sends the answer, and a message that still arrives has nowhere to send it. -->
  <div inert={kind === "press" && !key}>
    <LivePage bind:this={live} {id} html={address ? undefined : page.html} read={address ? read : undefined} isClosed={() => closed} name={page.name} {answered} file={page.html === undefined ? address : undefined} {bar} />
  </div>
  {#if sendError}<p role="alert">{sendError}</p>{/if}
  {#if answered}<span class="sent">Sent</span>{/if}
</div>

<style>
  .chat-page { width:100%; min-width:0; }
  .sent { color:var(--accent-done); font-size:var(--type-small); }
</style>
