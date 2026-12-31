<script lang="ts">
  import { bothNames, eitherName } from "../../../server/shared/renamedHeaders";
  import type { Snippet } from "svelte";
  import { clientFetch } from "../lib/clientIdentity";
  import { withoutHome } from "../../../server/shared/offlinePage";
  import { FILE_READ_LIMIT_MS } from "../lib/requestLimit/config";
  import { needsCopy } from "../lib/chatPages/chatPage";
  import { regularStaffOrigin } from "../lib/appPreview";

  let { file, onClose, children, actions, closeButton = $bindable() }: {
    file: { href: string; label: string; kind: string; downloadName?: string; source?: string } | null;
    onClose: () => void;
    children: Snippet;
    actions?: Snippet;
    closeButton?: HTMLButtonElement;
  } = $props();
  let preparing = $state(false);

  async function savePage(event: MouseEvent) {
    if (file?.kind !== "html") return;
    event.preventDefault();
    if (preparing) return;
    preparing = true;
    const { href, label, source } = file;
    try {
      let blob: Blob;
      if (source !== undefined) {
        let missing = false;
        const text = withoutHome(source, regularStaffOrigin(), () => { missing = true; });
        if ((missing || needsCopy(text)) && !window.confirm("This message has no saved copy of its local files. Save just the HTML?")) return;
        blob = new Blob(["\uFEFF", text], { type: "text/html" });
      } else {
        const response = await clientFetch(href, {
          headers: bothNames({ "X-Regular-Staff-Offline": "1" }), cache: "no-store", redirect: "error"
        }, FILE_READ_LIMIT_MS, "http");
        const result = eitherName(name => response.headers.get(name), "x-regular-staff-offline");
        if (!response.ok || !result) throw new Error();
        if (result !== "complete" && !window.confirm(decodeURIComponent(result) + "\nSave the page without these files?")) {
          await response.body?.cancel();
          return;
        }
        blob = await response.blob();
      }
      const link = document.createElement("a");
      link.download = /\.html?$/i.test(label) ? label : (label || "Page") + ".html";
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch {
      window.alert("Could not save this page. Check the connection and try again.");
    } finally { preparing = false; }
  }
</script>

<div class="ticket-artifact-bar">
  {@render children()}
  <div class="ticket-artifact-actions">
    {@render actions?.()}
    {#if file}
      <a class="ticket-artifact-action download" href={file.kind === "html" ? "#" : file.href}
        download={file.downloadName ?? file.label} aria-label={`Download ${file.label}`} title="Download"
        aria-busy={preparing} onclick={savePage}>
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.5v9M6 9l4 4 4-4M4.5 16h11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>{preparing ? "Preparing…" : "Download"}</span>
      </a>
    {/if}
    <button bind:this={closeButton} type="button" class="ticket-artifact-action" data-ticket-artifact-close onclick={onClose}>Close</button>
  </div>
</div>

<style>
  .download { display:flex; align-items:center; gap:var(--space-1); text-decoration:none; -webkit-app-region:no-drag; }
  .download svg { width:20px; height:20px; }
  .download[aria-busy=true] { cursor:progress; }
  .ticket-artifact-bar { container-type:inline-size; }
  @container (max-width: 470px) {
    .download span { display:none; }
    .ticket-artifact-actions { gap:var(--space-2); }
  }
</style>
