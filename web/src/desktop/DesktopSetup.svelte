<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { copyToClipboard } from "../lib/clipboard";
  import { COPIED_MARK_MS } from "../lib/copiedMark";
  import { desktopBridge } from "./bridge";
  import MarkdownBlock from "../components/MarkdownBlock.svelte";
  import Office from "../components/office/Office.svelte";
  import OfficeCards from "../components/office/OfficeCards.svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import HelloStep from "../components/office/HelloStep.svelte";
  import { helloLight } from "../components/office/helloLight.svelte";
  import { goBack } from "../components/office/stepBack";
  import TailscaleStep, { tailscaleStepNeeded } from "./TailscaleStep.svelte";
  import FindHomeStep from "./FindHomeStep.svelte";
  import ShareHomeStep from "./ShareHomeStep.svelte";
  import type { HomeSharingStart, ThisMacSetupView } from "../../../desktop/src/bridge";
  import installation from "../../../ops/mac-home/installation.md?raw";

  type Step = "hello" | "where" | "this-mac" | "tailscale" | "server" | "join-tailscale" | "find" | "address" | "share-tailscale" | "share";
  let step = $state<Step>("where");
  // Setup shows nothing until it knows whether it opened for sharing.
  let starting = $state(true);
  let stored = $state<string | null>(null);
  // The app came here because the owner removed this Mac on the Devices list.
  const removed = location.hash === "#removed";
  let picked = $state<string | null>(null);
  let busy = $state(false);

  // Only the first start of the app says hello.
  let saysHello = $state(false);
  const light = helloLight(() => starting || step === "hello");

  // Set when Add iPhone or Add a machine sent the person here to share the home on this Mac.
  let sharing = $state<HomeSharingStart | null>(null);
  let canStopSharing = $state(true);
  let finding = $state(false);
  // Cancel returns to the server, which a running or part-done sharing cannot.
  const canCancel = $derived(stored !== null && canStopSharing);

  /** What setting up this Mac shows over the step that asked. A new try keeps it until there is news. */
  let thisMac = $state<{ page: "progress" | "found" | "stopped"; view: ThisMacSetupView } | null>(null);
  let settingUp = $state(false);
  let stopWatching: (() => void) | undefined;
  const QUIET_MS = 15_000;
  let quiet = $state(false);
  let quietTimer: ReturnType<typeof setTimeout> | undefined;

  let address = $state("");
  let problem = $state("");
  // The home on this Mac answered, but its sharing did not finish. The main button continues it.
  let canContinueSharing = $state(false);
  let input = $state<HTMLInputElement>();

  let copied = $state(false);
  let copyProblem = $state("");
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let guideOpen = $state(false);
  let guideHost = $state<HTMLDivElement>();
  let guideObserver: MutationObserver | undefined;
  const command = installation.match(/<!-- panels-desktop-install-command -->\s*```sh\s*\n([\s\S]*?)\n```/)?.[1].trim() ?? "";
  // The guide ships offline. Supporting pages open from the official public product repository.
  const guide = installation.replace(/\]\((\.\.[^)]*)\)/g, (_, relative: string) =>
    `](${new URL(relative, "https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md").href})`);

  onMount(async () => {
    stopWatching = desktopBridge().onThisMacSetup?.(view => { follow(view); });
    const [address, view, share] = await Promise.all([
      desktopBridge().storedServerAddress(),
      desktopBridge().thisMacSetup!(),
      desktopBridge().homeSharingStart!(),
    ]);
    stored = address;
    sharing = share;
    if (sharing?.rename) step = "share";
    else if (sharing) step = await tailscaleStepNeeded() ? "share-tailscale" : "share";
    // Setup that is still running when this page opens again picks up where it is.
    else if (view.phase === "running") { settingUp = true; showProgress(view); void run(); }
    else if (address === null && !removed) { saysHello = true; step = "hello"; }
    starting = false;
  });
  onDestroy(() => { clearTimeout(copyTimer); clearTimeout(quietTimer); guideObserver?.disconnect(); stopWatching?.(); });

  function cancel(): void { void desktopBridge().returnToServer(); }
  function toWhere(): void {
    thisMac = null;
    picked = null;
    problem = "";
    canContinueSharing = false;
    step = "where";
  }

  function leaveSharing(): void { canStopSharing = true; toWhere(); }

  function follow(view: ThisMacSetupView): void {
    if (!settingUp) return;
    clearTimeout(quietTimer);
    quiet = false;
    // The checks before the download change nothing, so they show on the page that asked.
    if (view.phase === "running" ? view.step !== null : view.phase === "done") showProgress(view);
  }
  function showProgress(view: ThisMacSetupView): void {
    thisMac = { page: "progress", view };
    quietTimer = setTimeout(() => { quiet = true; }, QUIET_MS);
  }
  async function setUpThisMac(): Promise<void> {
    if (settingUp) return;
    settingUp = true;
    problem = "";
    canContinueSharing = false;
    await run();
  }
  /** Starts the setup, or joins the one that runs. */
  async function run(): Promise<void> {
    let view: ThisMacSetupView;
    try { view = await desktopBridge().setUpThisMac!(); }
    catch (error) { view = { downloaded: 0, size: null, detail: null, address: null, kept_command_note: null, step: null, phase: "failed", problem: error instanceof Error ? error.message : "Setup could not start. Try again." }; }
    follow(view);
    // After "done" the app opens the new home, so the light stays down until the page changes.
    if (view.phase === "done") return;
    settingUp = false;
    picked = null;
    thisMac = { page: view.phase === "found" ? "found" : "stopped", view };
  }

  async function pick(place: string): Promise<void> {
    if (busy || settingUp) return;
    // One press must not replace the home that this Mac already uses.
    if (place === "mac" && stored !== null) { step = "this-mac"; return; }
    picked = place;
    if (place === "mac") { await setUpThisMac(); return; }
    const needed = await askTailscale();
    if (step === "where") step = needed ? "tailscale" : "server";
    picked = null;
  }
  // A person who already uses Regular Staff joins it through Tailscale, with no address.
  async function joinExisting(): Promise<void> {
    if (busy || settingUp) return;
    const needed = await askTailscale();
    if (step === "where") step = needed ? "join-tailscale" : "find";
  }
  async function askTailscale(): Promise<boolean> {
    busy = true;
    try { return await tailscaleStepNeeded(); } finally { busy = false; }
  }

  async function connect(to: string): Promise<void> {
    if (busy || !to.trim()) return;
    busy = true;
    const continueSharing = canContinueSharing;
    problem = "";
    canContinueSharing = false;
    try {
      const result = await desktopBridge().useServerAddress(to, continueSharing);
      if (!result.ok && result.rename) {
        sharing = { purpose: "rename", resuming: false, rename: result.rename };
        thisMac = null;
        step = "share";
      } else if (!result.ok) {
        problem = result.problem;
        canContinueSharing = result.canContinueSharing === true;
        // One more press opens the new address.
        if (result.movedTo) {
          address = result.movedTo;
          if (thisMac?.page === "found") {
            thisMac = { page: "found", view: { ...thisMac.view, address: result.movedTo, moved: true } };
            problem = "";
          }
        }
      }
    } catch { problem = "The app could not connect. Try again."; }
    finally {
      busy = false;
      await tick();
      if (problem) { input?.focus(); input?.select(); }
    }
  }
  async function enterAddress(): Promise<void> {
    address = stored?.startsWith("https:") ? stored : "";
    step = "address";
    await tick();
    input?.focus();
  }
  function leaveAddress(): void { problem = ""; canContinueSharing = false; step = "find"; }

  function keyboard(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !canCancel || busy || settingUp || finding) return;
    event.preventDefault();
    cancel();
  }
  async function copy(): Promise<void> {
    copyProblem = "";
    if (!await copyToClipboard(command)) {
      copyProblem = "The command could not be copied. Select it and copy it.";
      return;
    }
    copied = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => copied = false, COPIED_MARK_MS);
  }
  async function openGuideAtStepFour(): Promise<void> {
    guideOpen = true;
    await tick();
    guideObserver?.disconnect();
    const scroll = (): boolean => {
      const heading = Array.from(guideHost?.querySelectorAll<HTMLElement>("h2, h3") ?? [])
        .find(node => node.textContent?.includes("4. Reach the home from a different device"));
      if (!heading) return false;
      heading.scrollIntoView({ block: "start" });
      heading.classList.remove("flash");
      void heading.offsetWidth;
      heading.classList.add("flash");
      return true;
    };
    if (!scroll() && guideHost) {
      guideObserver = new MutationObserver(() => { if (scroll()) guideObserver?.disconnect(); });
      guideObserver.observe(guideHost, { subtree: true, childList: true });
    }
  }
</script>

<svelte:window onkeydown={keyboard} />

{#snippet cancelButton()}
  {#if canCancel}<button type="button" class="button button--secondary" disabled={busy || settingUp} onclick={cancel}>Cancel</button>{/if}
{/snippet}
{#snippet problemText(text: string | null)}
  {#if text}<p class="office-problem" role="alert">{text}</p>{/if}
{/snippet}

<main data-desktop-setup>
  <Office lightDown={!light.up || settingUp && thisMac?.page === "progress"}>
    {#if starting}<!-- Nothing yet. -->
    {:else if thisMac?.page === "progress"}
      {@const view = thisMac.view}
      {@const at = view.phase === "done" ? 3 : ["download", "unpack", "install"].indexOf(view.step ?? "download")}
      {@const state = (row: number) => row < at ? "done" : row === at ? "runs" : "waits"}
      <OfficeStep name="progress" title="Setting up this Mac.">
        <div role="status">
          <OfficeLine state={state(0)}>Downloading{#if at === 0 && view.size}<span class="now">{Math.round(view.downloaded / 1_000_000)} of {Math.round(view.size / 1_000_000)} MB</span>{/if}</OfficeLine>
          <OfficeLine state={state(1)}>Checking</OfficeLine>
          <OfficeLine state={state(2)}>Installing{#if at === 2 && view.detail}<span class="now">{view.detail.replace(/\.$/, "")}</span>{/if}</OfficeLine>
        </div>
        {#if quiet}<p class="quiet" role="status">Still at work. This can take a few minutes.</p>{/if}
        {#if view.kept_command_note}<p class="kept">{view.kept_command_note}</p>{/if}
      </OfficeStep>
    {:else if thisMac?.page === "found"}
      {@const view = thisMac.view}
      <OfficeStep name="found" title={view.moved ? "It has moved." : "It is already there."} onback={busy || settingUp ? undefined : toWhere}>
        {#if problem}{@render problemText(problem)}{:else}<p class="result">{view.moved ? `Regular Staff moved from this Mac to ${view.address}.` : "Regular Staff already runs on this Mac."}</p>{/if}
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={busy || settingUp} onclick={() => problem && !canContinueSharing && !view.moved ? void setUpThisMac() : void connect(view.address ?? "")}>{busy || settingUp ? "Checking…" : canContinueSharing ? "Continue sharing" : problem && !view.moved ? "Try again" : "Connect to it"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if thisMac?.page === "stopped"}
      {@const view = thisMac.view}
      <OfficeStep name="stopped" title="Setup stopped." onback={settingUp ? undefined : toWhere}>
        {@render problemText(view.problem)}
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={settingUp} onclick={() => void setUpThisMac()}>{settingUp ? "Checking…" : "Try again"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if step === "hello"}
      <HelloStep lit={light.up} onnext={() => { step = "where"; }} />
    {:else if step === "where"}
      <OfficeStep name="where" wide onback={saysHello && !busy && !settingUp ? () => { step = "hello"; } : undefined} title="Where should Regular Staff live?"
        lead={removed ? "This Mac was removed from your Regular Staff. It erased what it kept." : stored !== null ? `Connected to ${stored}` : undefined}>
        <OfficeCards {picked} onpick={place => void pick(place)} cards={[
          { value: "mac", pictures: ["mac"], title: "This Mac", line: "It works while this Mac is awake." },
          { value: "server", pictures: ["server", "mac"], title: "My server + this Mac", line: "It works day and night." },
        ]} />
        <button type="button" class="office-link" disabled={busy || settingUp} onclick={() => void joinExisting()}>I already use Regular Staff on another computer</button>
        {#snippet buttons()}{@render cancelButton()}{/snippet}
      </OfficeStep>
    {:else if step === "this-mac"}
      <OfficeStep name="this-mac" title="Set up Regular Staff on this Mac." lead="This Mac then uses the new Regular Staff, and leaves the one that it uses now." onback={settingUp ? undefined : toWhere}>
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={settingUp} onclick={() => void setUpThisMac()}>{settingUp ? "Checking…" : "Set up"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if step === "tailscale"}
      <TailscaleStep name="tailscale" purpose="server" onready={() => step = "server"} onback={toWhere} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "join-tailscale"}
      <TailscaleStep name="join-tailscale" purpose="join" onready={() => step = "find"} onback={toWhere} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "share-tailscale" && sharing}
      <TailscaleStep name="share-tailscale" purpose={sharing.purpose === "iphone" ? "iphone" : "computer"} onready={() => step = "share"} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "share" && sharing}
      <ShareHomeStep purpose={sharing.purpose} resuming={sharing.resuming} rename={sharing.rename} bind:canCancel={canStopSharing} onleave={() => { goBack(leaveSharing); }} oncancel={stored !== null ? cancel : undefined} />
    {:else if step === "find"}
      <FindHomeStep bind:connecting={finding} onaddress={() => void enterAddress()} onback={toWhere} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "server"}
      <!-- "Show server setup in Mac app" replaces this step. -->
      <OfficeStep name="server" title="Put Regular Staff on your server." lead="Run this command on your server." onback={toWhere}>
        <div class="command"><span>{command}</span><button type="button" class="button button--ghost copy" onclick={copy}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" /><path d="M3 10.5V4a1 1 0 011-1h6.5" /></svg>{copied ? "Copied" : "Copy"}</button></div>
        {@render problemText(copyProblem)}
        <p class="hint">Then set up trusted access through Tailscale. Follow <button type="button" class="inline-link" onclick={openGuideAtStepFour}>step 4 of the guide</button>.</p>
        <button type="button" class="office-link" aria-expanded={guideOpen} aria-controls="guide" onclick={() => guideOpen = !guideOpen}>Installation guide</button>
        <div id="guide" class="guide" hidden={!guideOpen} bind:this={guideHost}><MarkdownBlock text={guide} /></div>
        {#snippet buttons()}
          <button type="button" class="button button--primary" onclick={() => step = "find"}>Find it</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if step === "address"}
      <OfficeStep name="address" title="Connect to your Regular Staff." onback={busy ? undefined : leaveAddress}>
        <form id="address-form" onsubmit={event => { event.preventDefault(); void connect(address); }}>
          <label for="address">Address</label>
          <input id="address" bind:this={input} bind:value={address} oninput={() => { problem = ""; canContinueSharing = false; }} placeholder="https://machine.tailnet.ts.net" spellcheck="false" autocomplete="url" disabled={busy} aria-invalid={problem ? "true" : undefined} aria-describedby={problem ? "problem" : undefined} />
          <div id="problem">{@render problemText(problem)}</div>
        </form>
        {#snippet buttons()}
          <button id="connect" type="button" class="button button--primary" disabled={busy || !address.trim()} onclick={() => void connect(address)}>{busy ? "Checking…" : canContinueSharing ? "Continue sharing" : "Connect"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {/if}
  </Office>
</main>

<style>
  .now { margin-left: var(--space-2); color: var(--tone-secondary); font-size: var(--type-small); font-variant-numeric: tabular-nums; }
  .kept { margin: var(--space-4) 0 0; color: var(--tone-secondary); font-size: var(--type-small); line-height: 1.45; overflow-wrap: anywhere; }
  .quiet { margin: var(--space-2) 0 0 28px; color: var(--tone-secondary); font-size: var(--type-small); }
  .result { overflow-wrap: anywhere; margin: 0; color: var(--tone-primary); font-size: 16px; line-height: 24px; }
  label { display: block; color: var(--tone-secondary); font-size: var(--type-small); margin-bottom: 6px; }
  input { box-sizing: border-box; width: 100%; height: 42px; padding: 0 14px; background: var(--surface-1); color: var(--tone-strong); border: 0; border-radius: var(--radius-md); font: 14px var(--font-ui); }
  input::placeholder { color: var(--office-card-secondary); }
  input:focus { outline: 2px solid var(--focus-ring); }
  #problem { margin-top: var(--space-3); }
  .hint { font-size: var(--type-small); color: var(--tone-secondary); margin: var(--space-3) 0 0; }
  .command { position: relative; background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-3) var(--setup-command-pad) var(--space-3) var(--space-4); font-family: var(--font-mono); font-size: var(--type-small); color: var(--tone-primary); line-height: 1.6; overflow-wrap: anywhere; }
  .copy { position: absolute; top: var(--setup-copy-inset); right: var(--setup-copy-inset); }
  .inline-link { font: inherit; color: inherit; text-decoration: underline; background: none; border: 0; padding: 0; cursor: pointer; }
  .guide { margin-top: var(--space-2); background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-4) var(--space-5); max-height: var(--setup-guide-height); overflow: auto; }
  .guide[hidden] { display: none; }
  .guide :global(.flash) { animation: flash var(--setup-flash-duration) var(--motion-ease); border-radius: var(--radius-sm); }
  @keyframes flash { 0%, 40% { background: var(--accent-surface); } 100% { background: transparent; } }
  @media (prefers-reduced-motion: reduce) { .guide :global(.flash) { animation: none; } }
</style>
