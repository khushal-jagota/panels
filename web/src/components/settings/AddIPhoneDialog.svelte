<script lang="ts">
  import { renderSVG } from "uqr";
  import { copyToClipboard } from "../../lib/clipboard";
  import { fetchJson } from "../../lib/api";
  import { iphoneConnectLink } from "../../lib/iphone/connectLink";
  import { desktopBridge } from "../../desktop/bridge";
  import { canShareHomeHere, startHomeSharing } from "../../desktop/homeSharing";
  import { openDialog, closeDialog, POP_AWAY } from "../../lib/motion/presence";
  import Button from "../Button.svelte";

  /* Add iPhone: one code that the iPhone's own Camera scans. The code is a link to
     regularstaff.com/connect with this home's Tailscale address after `#`. With the app
     installed, the link opens the app, which connects. Without it, the page sends the
     person to the app, and the app then opens on its own scanner for this same code. */
  type View =
    | { kind: "loading" }
    | { kind: "code"; link: string; svg: string }
    | { kind: "no-address"; share: boolean }
    | { kind: "error" };

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let view = $state.raw<View>({ kind: "loading" });
  let sent = $state<string | null>(null);

  export function open(): void {
    if (dialog.open) return;
    view = { kind: "loading" };
    sent = null;
    openDialog(dialog, { away: POP_AWAY });
    void read();
  }

  function close(): void {
    void closeDialog(dialog, { away: POP_AWAY });
  }

  async function read(): Promise<void> {
    try {
      const { home_address } = await fetchJson<{ home_address: string | null }>("/api/machines/home-address", { cache: "no-store" });
      // The Mac app with the home on this Mac sets up Tailscale itself. Elsewhere, the guide says how.
      if (home_address === null) { view = { kind: "no-address", share: await canShareHomeHere() }; return; }
      const link = iphoneConnectLink(home_address);
      view = { kind: "code", link, svg: renderSVG(link, { border: 2 }) };
    } catch {
      view = { kind: "error" };
    }
  }

  /** The Mac app opens its share menu. A browser uses its own share, or copies the link. */
  async function sendLink(link: string): Promise<void> {
    const bridge = desktopBridge();
    try {
      if (typeof bridge?.shareLink === "function") { await bridge.shareLink(); return; }
      if (typeof navigator.share === "function") {
        try { await navigator.share({ url: link }); } catch { /* The person closed the share sheet. */ }
        return;
      }
      sent = await copyToClipboard(link)
        ? "Link copied. Send it to your iPhone, and open it there."
        : "Regular Staff could not send the link. Scan the code instead.";
    } catch {
      sent = "Regular Staff could not send the link. Scan the code instead.";
    }
  }
</script>

<dialog bind:this={dialog} aria-labelledby={heading} oncancel={event => { event.preventDefault(); close(); }} data-add-iphone>
  <h2 id={heading}>Get Regular Staff on your iPhone</h2>
  {#if view.kind === "loading"}
    <p role="status">Loading…</p>
  {:else if view.kind === "code"}
    <div class="code" role="img" aria-label="Code that connects your iPhone">{@html view.svg}</div>
    <p>Open the Camera on your iPhone and point it at this code.</p>
    <p class="small">No Regular Staff on your iPhone yet? Scan anyway, or <a href="https://testflight.apple.com/join/xggptFBx" target="_blank" rel="noreferrer">get it on TestFlight</a>. Then scan this code once more in the app.</p>
    {#if sent}<p class="small" role="status">{sent}</p>{/if}
  {:else if view.kind === "no-address" && view.share}
    <p>Your iPhone reaches this Mac through Tailscale. Regular Staff sets it up for you, and restarts once.</p>
  {:else if view.kind === "no-address"}
    <p>Your iPhone reaches this home through Tailscale. Set up Tailscale Serve on this home first, then come back here.</p>
    <p class="small"><a href="https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md" target="_blank" rel="noreferrer">How to set up Tailscale</a></p>
  {:else}
    <p>Regular Staff cannot reach the server. Check the connection and try again.</p>
  {/if}
  <footer>
    {#if view.kind === "code"}
      {@const link = view.link}
      <Button variant="secondary" onclick={() => void sendLink(link)}>Send link instead</Button>
    {:else if view.kind === "no-address" && view.share}
      <Button variant="ghost" onclick={close}>Cancel</Button>
      <Button variant="primary" onclick={() => void startHomeSharing("iphone")}>Continue</Button>
    {:else if view.kind === "error"}
      <Button variant="secondary" onclick={() => { view = { kind: "loading" }; void read(); }}>Try again</Button>
    {/if}
    {#if !(view.kind === "no-address" && view.share)}<Button variant="primary" onclick={close}>Done</Button>{/if}
  </footer>
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .small { font-size:var(--type-small); }
  .small a { color:inherit; text-underline-offset:.2em; }
  /* The code stays black on white in both appearances, as a camera reads it best. */
  .code { width:200px; margin:var(--space-4) auto 0; padding:var(--space-2); border-radius:var(--radius-md); background:#fff; color:#000; }
  .code :global(svg) { display:block; width:100%; height:auto; }
  footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
</style>
