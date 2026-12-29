<script lang="ts">
  import { csvParseRows } from "d3-dsv";
  import FileUnavailable from "./FileUnavailable.svelte";
  import { clientFetch } from "../lib/clientIdentity";
  import { FILE_READ_LIMIT_MS } from "../lib/requestLimit/config";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import ManagedHtmlDocument from "./ManagedHtmlDocument.svelte";
  import FileWait from "./FileWait.svelte";
  import { observeVisibleContent, holdVisibleContentHeight, resetVisibleContentHeight } from "../lib/visibleContent";
  import { byteSizeText } from "../lib/byteSize";
  import { programAsksFirst } from "../lib/markdown/outsidePictures";
  import FilePreview from "./FilePreview.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import type { FilePreviewTarget } from "../lib/filePreview";
  import {
    MAX_TEXT_PREVIEW_BYTES,
    readTextPreview,
    resolvePreview
  } from "../lib/filePreview";

  let {
    target,
    reloadSignal = 0,
    registerArtifactFrame,
    inline = false, retainWhileSelected = false
  }: { target: FilePreviewTarget; reloadSignal?: number; registerArtifactFrame?: RegisterManagedArtifactFrame; inline?: boolean; retainWhileSelected?: boolean } = $props();

  let visible = $state(false);
  let selectedAdmitted = $state(false);
  let mounted = $derived(visible || retainWhileSelected && selectedAdmitted);
  let host: HTMLElement;
  function visibility(element: HTMLElement, _identity: string) {
    const stop = observeVisibleContent(element, next => { visible = next; if (next) selectedAdmitted = true; }, { canRetain: () => !error });
    return { destroy: stop, update() { resetVisibleContentHeight(element); } };
  }
  let resolved = $derived(resolvePreview(target));
  const readsText = $derived(["markdown", "table", "text"].includes(resolved.kind));
  let source = $state<string | null>(null);
  let cut = $state(false);
  /** Regular Staff answered that it does not serve the file, or no answer came. */
  let error = $state<"" | "missing" | "failed">("");
  let attempt = $state(0);
  let markdownVisited = $derived(resolved.kind === "markdown" ? [resolved.href] : []);

  /** The home sends the PDF of an agent that asks first only as a download. */
  let pdf = $state<"" | "shows" | "downloads">("");
  $effect(() => {
    if (!mounted || resolved.kind !== "pdf") return;
    const isOpen = programAsksFirst() === false;
    pdf = isOpen ? "shows" : "";
    if (isOpen) return;
    const controller = new AbortController();
    clientFetch(resolved.href, { method: "HEAD", signal: controller.signal }, FILE_READ_LIMIT_MS)
      .then(({ headers }) => { pdf = headers.get("content-disposition")?.startsWith("attachment") ? "downloads" : "shows"; })
      .catch(() => { if (!controller.signal.aborted) pdf = "shows"; });
    return () => controller.abort();
  });

  let displayedIdentity = "";
  $effect(() => {
    const current = resolved;
    const currentReloadSignal = reloadSignal;
    attempt;
    const identity = `${current.kind}/${current.href}`;
    const retained = mounted && displayedIdentity === identity;
    if (!retained) {
      source = null;
    }
    error = "";
    if (!mounted || !readsText) return;

    const limited = current.kind === "text" || current.target.kind === "conversation-file";
    const controller = new AbortController();
    clientFetch(current.href, {
      signal: controller.signal,
      cache: currentReloadSignal > 0 ? "no-store" : "default"
    }, FILE_READ_LIMIT_MS)
      .then(async (response) => {
        if (response.ok) return limited ? readTextPreview(response) : { text: await response.text(), cut: false };
        if (!controller.signal.aborted) error = response.status < 500 ? "missing" : "failed";
        return null;
      })
      .then((preview) => {
        if (preview === null || controller.signal.aborted) return;
        if (retained) holdVisibleContentHeight(host);
        source = preview.text;
        cut = preview.cut;
        displayedIdentity = identity;
      })
      .catch(() => {
        if (!controller.signal.aborted) error = "failed";
      });

    return () => controller.abort();
  });

</script>

<div class="visible-file-document" bind:this={host} use:visibility={`${resolved.kind}/${resolved.href}`} data-visible-content-failed={Boolean(error) || undefined}>
{#if !mounted}
  <div aria-hidden="true"></div>
{:else if resolved.kind === "html"}
  <ManagedHtmlDocument href={resolved.href} label={resolved.label} active={mounted} {reloadSignal} {registerArtifactFrame} />
{:else if resolved.kind === "pdf"}
  {#if pdf === "shows"}<iframe class="file-preview-document-frame" src={resolved.href} title={resolved.label}></iframe>
  {:else if pdf}<div class="file-preview file-preview--full"><a href={resolved.href} download="">Download {resolved.label}</a></div>{/if}
{:else if readsText}
  <div class="file-text" class:fill={!inline} class:waiting={source === null}>
  {#if error === "missing"}
    <FileUnavailable name={resolved.label} />
  {/if}
  {#if resolved.kind === "table" && source !== null}
    {@const rows = csvParseRows(source)}
    <table data-file-text>
      <thead><tr>{#each rows[0] ?? [] as cell}<th>{cell}</th>{/each}</tr></thead>
      <tbody>{#each rows.slice(1) as row}<tr>{#each row as cell}<td>{cell}</td>{/each}</tr>{/each}</tbody>
    </table>
  {:else if resolved.kind === "text" && source !== null}
    <pre data-file-text>{source}</pre>
  {:else if source !== null}
    <article class="file-preview-markdown-document" data-file-preview-markdown>
      <MarkdownBlock baseHref={resolved.href} text={source} depth={1} visited={markdownVisited} />
    </article>
  {/if}
  {#if cut && source !== null}
    <p class="cut" data-file-cut>Only the first {byteSizeText(MAX_TEXT_PREVIEW_BYTES)} is shown. <a href={resolved.href} download={resolved.label}>Download the whole file</a></p>
  {/if}
  </div>
  <FileWait name={resolved.label} load={`${resolved.href}\n${reloadSignal}\n${attempt}`} waiting={!error && source === null} failed={error === "failed"} onAgain={() => { attempt += 1; }} />
{:else}
  <FilePreview {target} mode="full" />
{/if}

</div>
<style>
  .visible-file-document { position: relative; width: 100%; height: 100%; min-height: 0; }
  .file-text.fill { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow-x: hidden; overflow-y: auto; }
  /* Room for the ring and the message until the text gives the box its height. */
  .file-text.waiting:not(.fill) { min-height: 10rem; }
  pre { margin:0; font-family:var(--font-mono); font-size:var(--type-xs); color:var(--text-default); white-space:pre-wrap; overflow-wrap:anywhere; }
  .cut { margin:var(--cv-s3) 0 0; font:var(--list-meta); color:var(--cv-t3); }
  .fill > :is(table, pre, .cut) { flex:none; }
  .fill > pre { padding:var(--space-5); }
  .fill > table { width:auto; margin:var(--space-5); }
  .fill > .cut { margin:0; padding:0 var(--space-5) var(--space-5); }
  table { width:100%; border-collapse:collapse; font:var(--list-meta); color:var(--cv-narration-ink); }
  td, th { text-align:right; border-bottom:var(--border-hairline) solid var(--cv-line); padding:var(--cv-s1); }
  th { font-weight:var(--cv-weight-label); color:var(--cv-t3); }
  td:first-child, th:first-child { text-align:left; }
</style>
