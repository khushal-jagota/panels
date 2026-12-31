<script lang="ts">
  import type { Snippet } from "svelte";
  import { attachmentKindLabel, attachmentDisplayName, type ComposerAttachment } from "./attachments";
  import { byteSizeText } from "../../../lib/byteSize";
  import type { PendingAttachment } from "../../../lib/conversation/attachmentUploads/contracts";
  let { attachments, inputDisabled, onChooseAgain, onRetry, onRemove, uploadProgress, first }: {
    attachments: readonly ComposerAttachment[];
    inputDisabled: boolean;
    onChooseAgain: () => void;
    onRetry: (upload: PendingAttachment) => void;
    onRemove: (attachment: ComposerAttachment) => void;
    uploadProgress: (upload: PendingAttachment) => string;
    /** Stands before the files. */
    first?: Snippet;
  } = $props();
  // Transfers change in place. Give each keyed tile fresh display values when the
  // draft republishes its list, but pass the original transfer to Retry and Remove.
  const tiles = $derived(attachments.map(upload => ({ ...upload, upload })));

  const notices = $derived([...new Set(attachments.flatMap(({ phase, notice }) => phase === "ready" && notice ? [notice] : []))]);

  /** The browser owns this local preview URL until the tile leaves the DOM. */
  function localFrame(node: HTMLVideoElement, file: File) {
    const url = URL.createObjectURL(file);
    node.src = `${url}#t=0.1`;
    return { destroy: () => URL.revokeObjectURL(url) };
  }
</script>

{#if attachments.length > 0 || first}
  <div class="chat-attachments" data-conversation-attachments aria-label="Attached and waiting to send">
    {@render first?.()}
    {#each tiles as item (item.id)}
      {@const uploadFailed = (item.phase === "failed" || item.phase === "interrupted")}
      <div
        class="chat-att"
        class:img={Boolean(item.previewUrl)}
        class:local={item.phase === "local"}
        class:file={!item.previewUrl}
        class:video={item.mediaType.startsWith("video/")}
        class:failed={uploadFailed}
        title={uploadFailed ? `${item.fileName}, ${uploadProgress(item)}` : `${item.fileName || "pasted image"}, ${attachmentKindLabel(item.fileName, item.mediaType)}, ${byteSizeText(item.byteCount)}`}
      >
        {#if item.previewUrl}
          <img src={item.previewUrl} alt={item.fileName} />
        {:else if item.mediaType.startsWith("video/")}
          <span class="chat-att-thumb" aria-hidden="true">
            {#if item.file}<video use:localFrame={item.file} muted playsinline preload="metadata" tabindex="-1"></video>{/if}
            <svg viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z" /></svg>
          </span>
        {:else}<span class="chat-att-kind" aria-hidden="true">{attachmentKindLabel(item.fileName, item.mediaType)}</span>{/if}
        <span class="chat-att-words" class:preview-status={Boolean(item.previewUrl)}><span class="chat-att-name">{attachmentDisplayName(item.fileName)}</span>
          <span class="chat-att-meta" role="status"><span class="chat-att-type">{uploadProgress(item)}</span></span>
        </span>
        {#if item.phase === "interrupted" || (item.phase === "failed" && !item.file)}
          <button type="button" class="cv-btn cv-btn--ghost cv-btn--small chat-att-again" onclick={() => onChooseAgain()}>Choose again</button>
        {/if}
        {#if item.phase === "failed" && item.file}
          <button type="button" class="cv-btn cv-btn--ghost cv-btn--small chat-att-again" onclick={() => onRetry(item.upload)}>Retry</button>
        {/if}
        {#if item.phase === "uploading"}
          <span
            class="chat-att-progress"
            role="progressbar"
            aria-label={`Uploading ${item.fileName}`}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={Math.floor(item.receivedBytes / Math.max(1, item.byteCount) * 100)}
            style:--chat-att-progress={Math.min(1, item.receivedBytes / Math.max(1, item.byteCount))}
          ></span>
        {/if}
        <button
          type="button"
          class="chat-att-x"
          aria-label={`Remove attachment ${item.fileName || "pasted image"}`}
          title="Remove"
          disabled={inputDisabled}
          onclick={() => onRemove(item.upload)}
        ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></button>
      </div>
    {/each}
  </div>
  {#each notices as notice (notice)}<p class="chat-att-notice" role="status">{notice}</p>{/each}
{/if}

<style>
  .chat-attachments { padding-block-start: 0; padding-inline-end: 0; }
  .chat-att {
    height: 76px;
    border: 1px solid var(--cv-surface-edge);
    border-radius: 10px;
    background: var(--cv-surface);
  }
  .chat-att.img { width: 76px; border: 0; }
  .chat-att.img img { border-radius: 10px; object-position: left top; }
  .chat-att.img.local img { object-fit:contain; object-position:center; }
  .chat-att.img::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--cv-media-edge); pointer-events: none; background: linear-gradient(rgb(0 0 0 / 55%), transparent) top / 100% 28px no-repeat; }
  .chat-att.file {
    gap: 10px;
    max-width: 240px;
    padding: 0 40px 0 var(--cv-s3);
  }
  .chat-att.video { max-width: 280px; }
  .chat-att-kind { width: 32px; height: 32px; background: transparent; color: var(--cv-quiet-ink); }
  .chat-att.file > .chat-att-kind { width: auto; }
  .chat-att-thumb { position: relative; flex: none; display: grid; place-items: center; overflow: hidden; width: 64px; height: 48px; border-radius: var(--cv-r-sm); background: var(--cv-raised); }
  .chat-att-thumb video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .chat-att-thumb svg { position: relative; width: 20px; height: 20px; padding: 4px; fill: var(--cv-primary-ink); border-radius: 50%; background: var(--cv-primary-fill); }
  .chat-att-words { gap: 0; }
  .preview-status { position: absolute; inset: auto 4px 4px; padding: 2px; background: var(--cv-surface); }
  .preview-status .chat-att-name { display: none; }
  .chat-att-name { color: var(--cv-ink); font-family: var(--cv-font); font-size: var(--cv-type-control); line-height: var(--cv-leading-control); font-weight: var(--cv-weight-label); }
  .chat-att-meta { color: var(--cv-t3); font-family: var(--cv-font); font-size: var(--cv-type-control); line-height: var(--cv-leading-control); font-variant-numeric: tabular-nums; }
  .chat-att.failed .chat-att-meta { color: var(--cv-danger); }
  /* The reason is the server's sentence: it takes two lines, and the title holds all of it. */
  .chat-att.file.failed { max-width: 360px; }
  .chat-att.file.failed .chat-att-type { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal; }
  .chat-att-notice { margin: 0; padding: 0 var(--cv-s3) var(--cv-s2); color: var(--cv-t2); font-family: var(--cv-font); font-size: var(--cv-type-control); line-height: var(--cv-leading-control); overflow-wrap: anywhere; user-select: text; }
  .chat-att-again { flex: none; margin-inline-start: auto; }
  .chat-att-progress { position: absolute; inset: auto var(--cv-s2) 4px var(--cv-s2); height: 2px; border-radius: 1px; background: rgb(var(--lift-rgb) / 10%); overflow: hidden; }
  .chat-att-progress::after { content: ""; display: block; height: 100%; background: var(--cv-t2); transform: scaleX(var(--chat-att-progress, 0)); transform-origin: left; transition: transform var(--cv-dur-base) linear; }
  .chat-att-x {
    top: 6px;
    right: 6px;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: rgb(20 20 20 / 85%);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 24%);
    color: var(--cv-ink);
    z-index: 1;
    transition: color var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .chat-att-x:hover:not(:disabled) { background: rgb(36 36 36 / 92%); color: #ffffff; } }
  .chat-att-x svg { display: block; width: 20px; height: 20px; padding: 5px; box-sizing: border-box; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
  .chat-att-x:disabled { color: var(--cv-t3); cursor: default; }
  .chat-att.file > .chat-att-x { top: 5px; right: 5px; }
</style>
