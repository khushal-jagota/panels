<script lang="ts">
  import { csvParseRows } from "d3-dsv";
  import FileUnavailable from "./FileUnavailable.svelte";
  import { clientFetch } from "../lib/clientIdentity";
  import { FILE_READ_LIMIT_MS } from "../lib/requestLimit/config";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import ManagedHtmlDocument from "./ManagedHtmlDocument.svelte";
  import FileWait from "./FileWait.svelte";
  /** A managed file in the viewer or the inline artifact tree.
   *
   * HTML runs directly from its managed file address. Markdown is fetched as source and
   * rendered through the ordinary markdown renderer, so managed links inside it keep the
   * same nested-preview and self-link bounds as everywhere else. Every other kind is the
   * shared preview at full size, which already knows how to draw an image, a player, or
   * a download line.
   */
  import { observeVisibleContent, holdVisibleContentHeight, resetVisibleContentHeight } from "../lib/visibleContent";
  import FilePreview from "./FilePreview.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import type { FilePreviewTarget } from "../lib/filePreview";
  import {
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
  const csv = $derived(inline && resolved.label.toLowerCase().endsWith(".csv"));
  let source = $state<string | null>(null);
  /** Panels answered that it does not serve the file, or no answer came. */
  let error = $state<"" | "missing" | "failed">("");
  let attempt = $state(0);
  let markdownVisited = $derived(resolved.kind === "markdown" ? [resolved.href] : []);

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
    if (!mounted || (current.kind !== "markdown" && !csv)) return;

    const controller = new AbortController();
    clientFetch(current.href, {
      signal: controller.signal,
      cache: currentReloadSignal > 0 ? "no-store" : "default"
    }, FILE_READ_LIMIT_MS)
      .then((response) => {
        if (response.ok) return response.text();
        if (!controller.signal.aborted) error = response.status < 500 ? "missing" : "failed";
        return null;
      })
      .then((body) => {
        if (body === null || controller.signal.aborted) return;
        if (retained) holdVisibleContentHeight(host);
        source = body;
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
{:else if resolved.kind === "markdown" || csv}
  <div class="file-text" class:fill={!inline} class:waiting={source === null}>
  {#if error === "missing"}
    <FileUnavailable name={resolved.label} />
  {/if}
  {#if csv && source !== null}
    {@const rows = csvParseRows(source)}
    <table>
      <thead><tr>{#each rows[0] ?? [] as cell}<th>{cell}</th>{/each}</tr></thead>
      <tbody>{#each rows.slice(1) as row}<tr>{#each row as cell}<td>{cell}</td>{/each}</tr>{/each}</tbody>
    </table>
  {:else if source !== null}
    <article class="file-preview-markdown-document" data-file-preview-markdown>
      <MarkdownBlock baseHref={resolved.href} text={source} depth={1} visited={markdownVisited} />
    </article>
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
  table { width:100%; border-collapse:collapse; font:var(--list-meta); color:var(--cv-narration-ink); }
  td, th { text-align:right; border-bottom:var(--border-hairline) solid var(--cv-line); padding:var(--cv-s1); }
  th { font-weight:var(--cv-weight-label); color:var(--cv-t3); }
  td:first-child, th:first-child { text-align:left; }
</style>
