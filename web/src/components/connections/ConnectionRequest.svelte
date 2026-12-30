<script lang="ts">
  import { personal_reply } from "../../../../server/shared/message_replies";
  import { untrack } from "svelte";
  import type { ConnectionCard, ConnectionCardRowBody } from "../../../../server/shared/conversationView";
  import { requestLines, visible } from "../../lib/conversation/connectionCard";
  import CardRow from "./CardRow.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* The mail or the data that waits for an answer, whole. */
  let { body, settled = null, bare = false }: { body: ConnectionCardRowBody; /** Stands as the label after the answer. */ settled?: string | null; /** Leaves out the line, where a line stands above it. */ bare?: boolean } = $props();
  /* A direct request names no tool, so its content is the only thing that says what it does. */
  let open = $state(untrack(() => settled === null && body.card.type === "action" && body.card.tool === null));
  const service = $derived(body.card as Exclude<ConnectionCard, { type: "cloud_setup" | "command" | "subagent_ask" }>);
  let textHeight = $state(0);
  let text = $state<HTMLPreElement>();
  const lineCount = $derived(body.card.type === "command" ? body.card.text.trimEnd().split("\n").length : 0);
  const isCut = $derived(textHeight > 0 && text !== undefined && text.scrollHeight > text.offsetHeight);
  const reply = $derived(body.card.type === "action" && personal_reply(body.card) ? JSON.parse(body.card.input) as Record<string, string> : null);
  const lines = $derived(body.card.type === "action" ? requestLines(body.card.input) : null);
</script>

{#snippet mark()}<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 4.5 3.5 3.5L3 11.5M8.5 11.5H13" /></svg>{/snippet}
{#snippet icon()}<ServiceIcon service={service.service} name={service.service_name} />{/snippet}
{#snippet requested()}
  {#if body.card.type === "command"}<pre>{visible(body.card.text)}</pre>
  {:else if body.card.type === "subagent_ask"}<pre>{visible([body.words.line, body.card.detail].filter(Boolean).join("\n\n"))}</pre>
  {:else if reply}
    <div class="reply">
      <dl>
        <dt>From</dt><dd>{visible(reply.from ?? "")}</dd>
        <dt>To</dt><dd>{#if reply.name && reply.name !== reply.to}<bdi>{visible(reply.name)}</bdi>{/if}{visible(reply.to ?? "")}</dd>
      </dl>
      {#if reply.message}<div class="original"><span>In reply to{reply.author ? " " + visible(reply.author) : ""}</span><div dir="auto">{visible(reply.original ?? "")}</div></div>{/if}
      {#if reply.fileId}<a class="attachment" href={"/files/connections/" + reply.fileId} download>{reply.format === "photo" ? "Photo" : "File"} · {visible(reply.filename ?? "")} ({reply.size} bytes)</a>{/if}
      {#if reply.reply}<div class="answer"><span>Reply</span><div dir="auto">{visible(reply.reply)}</div></div>{/if}
    </div>
  {:else if lines}
    {#if settled && body.words.detail}<p class="detail">{body.words.detail}</p>{/if}
    <div class="lines">{#each lines as line, position (position)}<div><span>{line.name}</span>{line.value}</div>{:else}<div>This tool gets no data.</div>{/each}</div>
  {/if}
{/snippet}
{#if bare}{@render requested()}
{:else if body.card.type === "command"}
  {#if settled}
    <CardRow icon={mark} label={settled} preview={body.words.title}>{@render requested()}</CardRow>
  {:else}
    <pre class="command" data-command-text bind:this={text} bind:offsetHeight={textHeight}>{visible(body.card.text)}</pre>
    {#if isCut}<p class="cut">{lineCount > 1 ? `${lineCount} lines.` : "One long line."} Scroll to read all of it.</p>{/if}
    <p class="note">{body.words.detail}</p>
  {/if}
{:else if body.card.type === "subagent_ask"}
  {#if settled}
    <CardRow icon={mark} label={settled} preview={body.words.title}>{@render requested()}</CardRow>
  {:else if body.card.detail}<pre class="command">{visible(body.card.detail)}</pre>{/if}
{:else if reply && !settled}
  {@render requested()}
{:else if lines}
  <CardRow {icon} label={settled ?? body.words.about ?? "The request"} preview={settled ? body.words.title : body.words.recipients} wholePreview={!settled} bind:open>
    {@render requested()}
  </CardRow>
{:else if settled}<CardRow {icon} label={settled} preview={body.words.title} />{/if}

<style>
  .reply { display:grid; gap:var(--cv-s3, 12px); min-width:0; overflow-wrap:anywhere; color:var(--cv-t1); }
  .reply dl { display:grid; grid-template-columns:max-content minmax(0, 1fr); gap:4px 14px; align-items:baseline; margin:0; }
  .reply dd { margin:0; font-variant-numeric:tabular-nums; }
  .reply dd bdi { display:block; font-weight:600; }
  .reply dt, .reply span { color:var(--cv-system-ink); font-size:var(--cv-type-caption); }
  .reply [dir] { white-space:pre-wrap; margin-top:3px; }
  .original { border-left:2px solid var(--cv-system-ink); padding-left:12px; color:var(--cv-t2); }
  .answer { padding:10px 14px; background:var(--surface-recessed); border-radius:var(--radius-lg); }

  .lines > div { white-space:pre-wrap; }
  .lines { display:grid; gap:var(--cv-s2); max-height:360px; overflow:auto; overscroll-behavior:contain; color:var(--cv-t2); }
  .lines span { display:block; color:var(--cv-system-ink); font-size:var(--cv-type-caption); line-height:var(--cv-leading-caption); }
  pre { margin:0; max-height:360px; overflow:auto; overscroll-behavior:contain; color:var(--cv-t2); font:var(--cv-type-caption)/var(--cv-leading-caption) var(--cv-mono, monospace); white-space:pre-wrap; overflow-wrap:anywhere; }
  .command { padding:var(--cv-s2) var(--cv-s3, 12px); border-radius:var(--cv-r-lg); background:var(--cv-list-card); }
  .cut { margin:var(--cv-s2) 0 0; color:var(--cv-t1); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); }
  .note { margin:var(--cv-s2) 0 0; color:var(--cv-t2); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); }
  .detail { margin:0; color:var(--cv-t2); }
</style>
