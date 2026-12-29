<script lang="ts">
  import { connectMac, allowOnMac, MAC_SOURCE_NAMES, type MacSource, type MacSourceView } from "../../lib/memory/macSources";
  import type { MemoryView } from "../../lib/memory/memory";
  import { closeDialog, dialogClosing, openDialog } from "../../lib/motion/presence";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { settingsHref } from "../../lib/settings/address";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import MacSourceIcon from "./MacSourceIcon.svelte";

  /* Connects one source, and follows it until the person allowed it on the Mac. The server watches the Mac,
     so the person can close the sheet, or start on a phone and go on at the Mac. */
  let { view, changed }: { view: MemoryView; changed: () => Promise<unknown> } = $props();
  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let source = $state<MacSource>("imessage");
  /** False until the person read what the source gives and pressed Continue. */
  let following = $state(false);
  let picked = $state<string | null>(null);
  /** The person opened the settings of macOS from this sheet. */
  let opened = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const name = $derived(MAC_SOURCE_NAMES[source]);
  const machineId = $derived(picked ?? view.macs.find(mac => !mac.is_away)?.machine_id ?? view.macs[0]?.machine_id ?? "");
  const mac = $derived(view.macs.find(one => one.machine_id === machineId)?.name ?? "");
  const chosen = $derived<MacSourceView | null>(view.mac_sources?.[source] ?? null);
  const kind = $derived(chosen?.state.kind);

  export function connect(next: MacSource): void { show(next, false); }
  export function follow(next: MacSource): void { show(next, true); }
  function show(next: MacSource, isChosen: boolean): void {
    source = next;
    following = isChosen;
    picked = isChosen ? view.mac_sources![next]!.machine_id : null;
    opened = false;
    error = null;
    openDialog(dialog);
    dialog.focus({ preventScroll: true });
  }
  const close = () => void closeDialog(dialog);
  async function press(work: () => Promise<unknown>, done: () => void): Promise<void> {
    busy = true;
    error = null;
    try { await work(); await changed(); done(); }
    catch (failure) { error = saveFailureText(failure, "Could not do this."); }
    finally { busy = false; }
  }
  const connectNow = () => { picked = machineId; void press(() => connectMac(source, machineId), () => { following = true; opened = false; }); };
  const allow = () => void press(() => allowOnMac(source), () => { opened = true; });
  function escape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !dialog.open || event.defaultPrevented) return;
    event.preventDefault();
    if (!dialogClosing(dialog)) close();
  }
</script>

<svelte:window onkeydown={escape} />

{#snippet head(title: string, line: string)}
  <div class="hero">
    <span class="plate"><MacSourceIcon {source} size={36} /></span>
    <h2 id={heading}>{title}</h2>
    <span>{line}</span>
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
{/snippet}
{#snippet wide(label: string, onclick: () => void, variant: "primary" | "secondary" = "primary")}
  <Button {variant} class="wide" disabled={busy} {onclick}>{label}</Button>
{/snippet}
{#snippet wait(text: string)}<p class="waiting" role="status"><span class="spin" aria-hidden="true"></span>{text}</p>{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="mac-sheet" aria-labelledby={heading} tabindex="-1" data-mac-source-sheet
  oncancel={event => { event.preventDefault(); close(); }} onclick={event => { if (event.target === dialog) close(); }}>
  <div class="body">
    <button type="button" class="close" aria-label="Close" onclick={close}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
    {#if view.macs.length === 0}
      {@render head(`${name} needs a Mac`, "No Mac here has GBrain Helper yet")}
      <div class="say"><p>It is the small app that reads for your staff. Add a Mac, or update the one that you have.</p></div>
      <Button variant="primary" class="wide" href={settingsHref("machines")}>Open Machines</Button>
    {:else if !following}
      {#if source === "imessage"}
        {@render head("Connect iMessage", "Read your messages")}
        <div class="say"><p><strong>All your agents can read your messages</strong>, also what other people wrote to you.</p><p>It starts with the last 30 days. It never sends.</p></div>
      {:else}
        {@render head("Connect Apple Contacts", "Read names, numbers and email addresses")}
        <div class="say"><p><strong>All your agents can read your contacts.</strong></p><p>macOS asks next, on {mac}. Its text says “read and update”. Regular Staff only reads. An agent that works on {mac} can turn updates on.</p></div>
      {/if}
      <div class="mac"><span>Mac</span><ChoiceMenu label="Mac" variant="ghost" options={view.macs.map(one => ({ value: one.machine_id, label: one.is_away ? `${one.name}, away` : one.name }))} value={machineId} onchange={value => { picked = value; }} /></div>
      {#if source === "imessage"}<p class="hint">Messages come from one Mac only.</p>{/if}
      {@render wide("Continue", connectNow)}
    {:else if kind === "ready"}
      <div data-mac-source-connected>{@render head(`${name} is connected`, "All your agents can read it.")}</div>
      <p class="learns">{view.choices?.enabled ? "Self-improving staff now learns from it." : "Self-improving staff will learn from it after you turn it on."}</p>
      {@render wide("Done", close)}
    {:else if kind === "away"}
      {@render head(`Open ${mac}`, "It is away")}
      {@render wait("Goes on when the Mac is back.")}
    {:else if chosen?.state.kind === "failed"}
      {@render head(`${name} is not connected`, mac)}
      <p class="error" role="alert">{chosen.state.reason}</p>
      {@render wide("Try again", connectNow)}
    {:else if kind === "not_asked"}
      {@render head("Connect Apple Contacts", "macOS asks for it")}
      {@render wait(`Answer on ${mac}.`)}
      {@render wide("Ask again", allow, "secondary")}
    {:else if kind === "no_access" && opened}
      {@render head(`Allow it on ${mac}`, "Goes on when GBrain Helper is on")}
      {@render wait("Turn on GBrain Helper.")}
      {@render wide("Open System Settings again", allow, "secondary")}
    {:else if kind === "no_access" && source === "imessage"}
      {@render head(`Allow it on ${mac}`, "macOS keeps your messages locked")}
      <div class="say"><p>Turn on <strong>GBrain Helper</strong> under Full Disk Access. It is the small app that reads for your staff.</p>
        <p>macOS has no smaller access for messages. GBrain Helper uses it only for your messages. An agent that works on {mac} can also ask it for all of them.</p></div>
      {@render wide("Open System Settings", allow)}
    {:else if kind === "no_access"}
      {@render head("Apple Contacts has no access", "macOS asks only once")}
      <div class="say"><p>On {mac}, turn on <strong>GBrain Helper</strong> in System Settings, under Contacts.</p></div>
      <div class="keys">{@render wide("Open System Settings", allow)}{@render wide("Not now", close, "secondary")}</div>
    {:else}
      {@render head(`Connect ${name}`, mac)}
      {@render wait("Starting GBrain Helper on the Mac.")}
    {/if}
  </div>
</dialog>

<style>
  .mac-sheet { width:420px; max-width:calc(100% - 2 * var(--space-4)); max-height:calc(100% - 2 * var(--space-4)); margin:auto; padding:0; overflow-x:clip; overflow-y:auto; border:0; border-radius:16px; background:var(--surface-rail); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .mac-sheet:focus { outline:0; }
  .mac-sheet::backdrop { background:var(--scrim); }
  .body { position:relative; box-sizing:border-box; padding:var(--space-5); }
  .close { position:absolute; z-index:1; top:12px; right:12px; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); cursor:pointer; }
  .close:hover { color:var(--tone-strong); }
  .close svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; }
  .hero { display:flex; flex-direction:column; align-items:center; gap:var(--space-1); margin-bottom:20px; text-align:center; font-size:var(--type-row); color:var(--tone-tertiary); overflow-wrap:anywhere; }
  .plate { display:grid; place-items:center; width:56px; height:56px; margin-bottom:10px; border-radius:14px; background:var(--surface-input); }
  h2 { margin:0; font-size:17px; line-height:24px; font-weight:600; color:var(--tone-strong); }
  p { margin:0 0 var(--space-3); font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); text-align:center; overflow-wrap:anywhere; }
  .say { display:grid; gap:var(--space-2); margin-bottom:var(--space-4); }
  .say p { margin:0; text-wrap:balance; }
  strong { font-weight:600; color:var(--tone-strong); }
  .mac { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); min-height:42px; margin-bottom:var(--space-3); padding-left:var(--space-3); border-radius:10px; background:var(--surface-recessed); font-size:var(--type-row); color:var(--tone-secondary); }
  .hint { font-size:var(--type-small); color:var(--tone-tertiary); }
  .learns { margin:calc(-1 * var(--space-4)) 0 20px; color:var(--tone-tertiary); }
  .error { color:var(--accent-error); }
  .keys { display:grid; gap:var(--space-3); }
  .body :global(.wide) { width:100%; justify-content:center; min-height:36px; }
  .waiting { display:flex; align-items:center; justify-content:center; gap:var(--space-2); }
  .spin { flex:none; width:14px; height:14px; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (max-width:720px) { .mac-sheet { width:100%; max-width:100%; max-height:92%; margin:auto 0 0; border-radius:18px 18px 0 0; } .body { padding-bottom:calc(var(--space-5) + env(safe-area-inset-bottom)); } .close { width:36px; height:36px; } .body :global(.wide) { min-height:44px; } }
  @media (prefers-reduced-motion:reduce) { .spin { animation:none; } }
</style>
