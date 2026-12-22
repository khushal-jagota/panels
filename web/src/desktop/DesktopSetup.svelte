<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { COPIED_MARK_MS } from "../lib/copiedMark";
  import { desktopBridge } from "./bridge";
  import MarkdownBlock from "../components/MarkdownBlock.svelte";
  import TailscaleStep, { tailscaleStepNeeded } from "./TailscaleStep.svelte";
  import FindHomeStep, { canFindHome, type FindHomeAction } from "./FindHomeStep.svelte";
  import ShareHomeStep, { type ShareHomeAction } from "./ShareHomeStep.svelte";
  import type { HomeSharingStart } from "../../../desktop/src/bridge";
  import installation from "../../../ops/mac-home/installation.md?raw";
  import type { ThisMacSetupView } from "../../../desktop/src/bridge";

  type Step = "where" | "tailscale" | "join-tailscale" | "find" | "have" | "install" | "connect" | "share-tailscale" | "share";
  let step = $state<Step>("where");
  let reverse = $state(false);
  let place = $state<"local" | "remote" | null>(null);
  let have = $state<"yes" | "no" | null>(null);
  let stored = $state<string | null>(null);
  // The app came here because the owner removed this Mac on the Devices list.
  const removed = location.hash === "#removed";
  let local = $state("http://127.0.0.1:8767");
  let address = $state("");
  let problem = $state("");
  // The home on this Mac answered, but its sharing did not finish. The main button continues it.
  let canContinueSharing = $state(false);
  let busy = $state(false);
  let copied = $state(false);
  let copyProblem = $state("");
  let guideOpen = $state(false);
  let input = $state<HTMLInputElement>();
  let body = $state<HTMLDivElement>();
  let guideHost = $state<HTMLDivElement>();
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let guideObserver: MutationObserver | undefined;
  let findAction = $state<FindHomeAction>(null);
  // Set when Add iPhone or Add a machine sent the person here to share the home on this Mac.
  let sharing = $state<HomeSharingStart | null>(null);
  let shareAction = $state<ShareHomeAction>(null);
  // Setup shows nothing until it knows whether it opened for sharing.
  let starting = $state(true);
  // Cancel returns to the server, which a running or part-done sharing cannot.
  const canCancel = $derived(stored !== null && !shareAction?.busy && !shareAction?.changed);
  // The address form opened from the find step, so Back returns there.
  let addressFromFind = $state(false);
  const findOffered = canFindHome();
  let thisMac = $state<ThisMacSetupView | null>(null);
  let stopWatching: (() => void) | undefined;
  const settingUp = $derived(thisMac?.phase === "running");
  // An app before bridge version 6 cannot set up this Mac, and shows the install command instead.
  const canSetUpHere = desktopBridge().setUpThisMac !== undefined;
  const setsUpHere = $derived(step === "install" && place === "local" && canSetUpHere);
  const command = installation.match(/<!-- panels-desktop-install-command -->\s*```sh\s*\n([\s\S]*?)\n```/)?.[1].trim() ?? "";
  // The guide ships offline. Supporting pages open from the official public product repository.
  const guide = installation.replace(/\]\((\.\.[^)]*)\)/g, (_, relative: string) =>
    `](${new URL(relative, "https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md").href})`);
  const canContinue = $derived(!busy && !settingUp && (step === "where" ? place !== null : step === "tailscale" || step === "join-tailscale" || step === "find" || step === "share-tailscale" || step === "share" ? false : step === "have" ? have !== null : step === "connect" ? address.trim().length > 0 : true));
  const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

  onMount(async () => {
    stopWatching = desktopBridge().onThisMacSetup?.(view => thisMac = view);
    [stored, local, thisMac, sharing] = await Promise.all([
      desktopBridge().storedServerAddress(),
      desktopBridge().localServerAddress(),
      desktopBridge().thisMacSetup?.() ?? null,
      desktopBridge().homeSharingStart?.() ?? null,
    ]);
    if (sharing?.rename) step = "share";
    else if (sharing) step = await tailscaleStepNeeded() ? "share-tailscale" : "share";
    // Setup that is still running when this page opens again picks up where it is.
    else if (thisMac?.phase === "running") { place = "local"; have = "no"; step = "install"; }
    starting = false;
  });
  onDestroy(() => { clearTimeout(copyTimer); guideObserver?.disconnect(); stopWatching?.(); });

  function choosePlace(value: "local" | "remote"): void {
    if (place !== value) have = null;
    place = value;
  }
  async function show(value: Step, back = false): Promise<void> {
    reverse = back;
    step = value;
    clearProblem();
    if (value === "connect" && !back) address = place === "local" ? local : stored?.startsWith("https:") ? stored : "";
    await tick();
    body?.scrollTo({ top: 0 });
    if (value === "connect") { input?.focus(); input?.select(); }
    else (body?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? body?.querySelector<HTMLElement>('[role="radio"], a.button, .disclose'))?.focus({ preventScroll: true });
  }
  function clearProblem(): void {
    problem = "";
    canContinueSharing = false;
  }
  function forward(): void {
    if (!canContinue) return;
    if (step === "where") void leaveWhere();
    else if (step === "have") void show(have === "yes" ? "connect" : "install");
    else if (setsUpHere) void setUpThisMac();
    else if (step === "install") void show("connect");
    else void connect();
  }
  // A server on another machine is reached over Tailscale, so that path asks for it first.
  async function leaveWhere(): Promise<void> {
    if (place === "local") return show("have");
    busy = true;
    const needed = await tailscaleStepNeeded();
    busy = false;
    if (step === "where") await show(needed ? "tailscale" : "have");
  }
  // A person who already uses Regular Staff joins it through Tailscale, with no address.
  async function joinExisting(): Promise<void> {
    if (busy) return;
    busy = true;
    const needed = await tailscaleStepNeeded();
    busy = false;
    if (step === "where") await show(needed ? "join-tailscale" : "find");
  }
  function enterAddress(): void {
    place = "remote";
    have = "yes";
    addressFromFind = true;
    void show("connect");
  }
  async function setUpThisMac(): Promise<void> {
    // After a problem the server that answered may have gone, so the next press checks again.
    if (thisMac?.phase === "found" && thisMac.address && (!problem || canContinueSharing || thisMac.moved)) {
      address = thisMac.address;
      await connect();
      return;
    }
    clearProblem();
    try { thisMac = await desktopBridge().setUpThisMac!(); }
    catch (error) { thisMac = { downloaded: 0, size: null, detail: null, address: null, step: null, phase: "failed", problem: error instanceof Error ? error.message : "Setup could not start. Try again." }; }
  }
  function back(): void {
    if (busy || settingUp || findAction?.busy) return;
    if (step === "connect" && addressFromFind) { addressFromFind = false; void show("find", true); return; }
    void show(step === "tailscale" || step === "join-tailscale" || step === "find" || step === "have" ? "where" : step === "install" ? "have" : have === "no" ? "install" : "have", true);
  }
  function keyboard(event: KeyboardEvent): void {
    if (busy || settingUp || findAction?.busy) return;
    if (step === "find" && event.key === "Enter" && findAction && !(event.target as HTMLElement).closest("a, .inline-link, .assist-bar")) {
      event.preventDefault(); findAction.run(); return;
    }
    if (event.key === "Escape" && canCancel) { event.preventDefault(); void desktopBridge().returnToServer(); }
    if (event.key === "Enter" && !(event.target as HTMLElement).closest('form, a, .copy, .disclose, .inline-link, .assist-bar')) {
      event.preventDefault(); forward();
    }
  }
  function tileKeys(event: KeyboardEvent, index: number): void {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const next = index === 0 ? 1 : 0;
    if (step === "where") choosePlace(next === 0 ? "local" : "remote");
    else have = next === 0 ? "yes" : "no";
    (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }
  async function connect(): Promise<void> {
    if (busy || !address.trim()) return;
    busy = true;
    const continueSharing = canContinueSharing;
    clearProblem();
    try {
      // The app reads an address without a scheme as HTTPS.
      if (place === "remote" && /^(?!https:)[a-z][a-z0-9+.-]*:\/\//i.test(address.trim())) {
        problem = "Enter the Tailscale HTTPS address, such as machine.tailnet.ts.net.";
      } else {
        const result = await desktopBridge().useServerAddress(address, continueSharing);
        if (!result.ok && result.rename) {
          sharing = { purpose: "rename", resuming: false, rename: result.rename };
          void show("share");
        } else if (!result.ok) {
          problem = result.problem;
          canContinueSharing = result.canContinueSharing === true;
          if (result.movedTo) {
            // One more press opens the new address.
            problem = `${result.problem} Connect to it there.`;
            address = result.movedTo;
            if (thisMac?.phase === "found") thisMac = { ...thisMac, address: result.movedTo, moved: true };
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
  async function copy(): Promise<void> {
    copyProblem = "";
    try {
      await navigator.clipboard.writeText(command);
      copied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copied = false, COPIED_MARK_MS);
    } catch { copyProblem = "The command could not be copied. Select it and copy it."; }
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

{#snippet tickMark()}
  <i class="tick" aria-hidden="true"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5" /></svg></i>
{/snippet}
<main class="setup" data-desktop-setup>
  <div class="window-top-row" aria-hidden="true"></div>
  <div class="assist-body" bind:this={body}>
    <div class="assist-col">
      {#if !starting}{#key step}
        <section class="step" class:reverse aria-labelledby="setup-title" data-step={step}>
          {#if step === "where"}
            <img class="mark" src="/static/icon-192.png" alt="" />
            {#if removed}<p class="removed" role="status">This Mac was removed from your Regular Staff. It erased what it kept.</p>{/if}
            <h1 id="setup-title">{stored !== null ? "Change server" : "Where does Regular Staff run?"}</h1>
            <p class="lead">{#if stored !== null}Connected to <b>{stored}</b>{:else}This app can set up Regular Staff on this Mac, or open it on another machine.{/if}</p>
            <div class="tiles" role="radiogroup" aria-labelledby="setup-title">
              {#each ["local", "remote"] as value, index}
                <button type="button" class="tile" role="radio" aria-checked={place === value} tabindex={place === value || (place === null && index === 0) ? 0 : -1}
                  onclick={() => choosePlace(value as "local" | "remote")} ondblclick={() => { choosePlace(value as "local" | "remote"); forward(); }} onkeydown={event => tileKeys(event, index)}>
                  <svg class="glyph" aria-hidden="true" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
                    {#if value === "local"}<rect x="5" y="6" width="18" height="12.5" rx="1.75" /><path d="M2.5 22h23" />{:else}<rect x="4" y="5" width="20" height="7" rx="1.75" /><rect x="4" y="16" width="20" height="7" rx="1.75" /><path d="M8.5 8.5h.01M8.5 19.5h.01" stroke-width="2.2" stroke-linecap="round" />{/if}
                  </svg>
                  {@render tickMark()}
                  <strong>{value === "local" ? "On this Mac" : "On another machine"}</strong><span>{value === "local" ? "Keep this Mac on while work continues." : "Connect over Tailscale to a Linux or Apple Silicon home."}</span>
                </button>
              {/each}
            </div>
            {#if findOffered}
              <button type="button" class="join" disabled={busy} onclick={joinExisting}>
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9a2.5 2.5 0 003.5 0l2-2A2.5 2.5 0 009 3.5l-.7.7M9 7a2.5 2.5 0 00-3.5 0l-2 2A2.5 2.5 0 007 12.5l.7-.7" /></svg>
                <span>I already use Regular Staff on another computer</span>
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4" /></svg>
              </button>
            {/if}
          {:else if step === "tailscale"}
            <TailscaleStep purpose="server" onready={() => void show("have")} />
          {:else if step === "join-tailscale"}
            <TailscaleStep purpose="join" onready={() => void show("find")} />
          {:else if step === "share-tailscale"}
            <TailscaleStep purpose="share" onready={() => void show("share")} />
          {:else if step === "share" && sharing}
            <ShareHomeStep purpose={sharing.purpose} resuming={sharing.resuming} rename={sharing.rename} bind:action={shareAction} />
          {:else if step === "find"}
            <FindHomeStep bind:action={findAction} onseparate={() => void show("where", true)} onaddress={enterAddress} />
          {:else if step === "have"}
            <h1 id="setup-title">Is Regular Staff already on {place === "local" ? "this Mac" : "that machine"}?</h1>
            <div class="tiles" role="radiogroup" aria-labelledby="setup-title">
              {#each ["yes", "no"] as value, index}
                <button type="button" class="tile" role="radio" aria-checked={have === value} tabindex={have === value || (have === null && index === 0) ? 0 : -1}
                  onclick={() => have = value as "yes" | "no"} ondblclick={() => { have = value as "yes" | "no"; forward(); }} onkeydown={event => tileKeys(event, index)}>
                  <svg class="glyph" aria-hidden="true" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    {#if value === "yes"}<path d="M12 16a4.5 4.5 0 006.4 0l3.6-3.6a4.5 4.5 0 00-6.4-6.4l-1.2 1.2M16 12a4.5 4.5 0 00-6.4 0L6 15.6a4.5 4.5 0 006.4 6.4l1.2-1.2" />{:else}<path d="M14 4.5v13M8.5 12l5.5 5.5 5.5-5.5M5 23h18" />{/if}
                  </svg>
                  {@render tickMark()}
                  <strong>{value === "yes" ? "Yes, connect to it" : "No, install it"}</strong><span>{value === "yes" ? "The server address is required." : place === "local" && canSetUpHere ? "This app sets it up for you." : "One command installs the server and machine code."}</span>
                </button>
              {/each}
            </div>
          {:else if setsUpHere}
            <h1 id="setup-title">Set up Regular Staff on this Mac</h1>
            {#if thisMac?.phase === "found"}
              <p class="lead">{#if thisMac.moved}Regular Staff moved from this Mac to <b>{thisMac.address}</b>. Connect to it there.{:else}Regular Staff already runs on this Mac, at <b>{thisMac.address}</b>. Connect to it.{/if}</p>
              {#if problem}<p class="problem" role="alert"><span>{problem}</span></p>{/if}
            {:else}
              <p class="lead">The app downloads Regular Staff and starts it on this Mac. It keeps running when you close the app, and starts again when you log in.</p>
              {#if thisMac && thisMac.phase !== "idle"}
                <ol class="progress" aria-live="polite">
                  {#each [["download", thisMac.size ? `Downloading Regular Staff (${megabytes(thisMac.downloaded)} of ${megabytes(thisMac.size)})` : "Downloading Regular Staff"], ["unpack", "Checking the download"], ["install", thisMac.detail ? `Installing: ${thisMac.detail}` : "Installing and starting Regular Staff"]] as [key, label], index}
                    {@const at = ["download", "unpack", "install"].indexOf(thisMac.step ?? "")}
                    {@const state = thisMac.phase === "done" || index < at ? "done" : index === at ? (thisMac.phase === "failed" ? "stopped" : "run") : "wait"}
                    <li data-progress={key} data-state={state}>
                      <span class="mark-state" aria-hidden="true">{#if state === "done"}{@render tickMark()}{:else if state === "run"}<i class="spinner"></i>{:else}<i class="dot"></i>{/if}</span>{label}
                    </li>
                  {/each}
                </ol>
              {/if}
              {#if thisMac?.phase === "failed"}<p class="problem" role="alert"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v3.75M8 11h.01" /></svg><span>{thisMac.problem}</span></p>{/if}
            {/if}
          {:else if step === "install"}
            <h1 id="setup-title">Install Regular Staff on {place === "local" ? "this Mac" : "the other machine"}</h1>
            <p class="hint">{place === "local" ? "Run this command in Terminal:" : "Run this command on that machine:"}</p>
            <div class="command"><span>{command}</span><button type="button" class="button button--ghost copy" onclick={copy}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" /><path d="M3 10.5V4a1 1 0 011-1h6.5" /></svg>{copied ? "Copied" : "Copy"}</button></div>
            {#if copyProblem}<p class="problem" role="alert">{copyProblem}</p>{/if}
            <p class="hint">{#if place === "local"}The installer prints the server’s address when it is ready.{:else}Set up trusted access through Tailscale. Follow <button type="button" class="inline-link" onclick={openGuideAtStepFour}>step 4 of the guide</button> before the next step.{/if}</p>
            <button type="button" class="button button--ghost disclose" aria-expanded={guideOpen} aria-controls="guide" onclick={() => guideOpen = !guideOpen}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>Installation guide
            </button>
            <div id="guide" class="guide" hidden={!guideOpen} bind:this={guideHost}><MarkdownBlock text={guide} /></div>
          {:else}
            <h1 id="setup-title">Connect to the server</h1>
            <p class="lead">{#if have === "no"}{#if place === "local"}Use the address the installer printed.{:else}Use the address from <code>tailscale serve status</code>.{/if}{:else}{place === "local" ? "This is the default address for a server on this Mac." : "Use the server’s Tailscale HTTPS address."}{/if}</p>
            <form id="address-form" onsubmit={event => { event.preventDefault(); void connect(); }}>
              <label for="address">{place === "local" ? "Local server address" : "Tailscale HTTPS address"}</label>
              <input id="address" bind:this={input} bind:value={address} oninput={clearProblem} placeholder={place === "local" ? local : "https://machine.tailnet.ts.net"} spellcheck="false" autocomplete="url" disabled={busy} aria-invalid={problem ? "true" : undefined} aria-describedby={problem ? "problem" : undefined} />
              <p id="problem" class="problem" role="alert">{#if problem}<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v3.75M8 11h.01" /></svg><span>{problem}</span>{/if}</p>
            </form>
          {/if}
        </section>
      {/key}{/if}
    </div>
  </div>
  <footer class="assist-bar">
    {#if canCancel}<button type="button" class="button button--ghost button--main" disabled={busy || settingUp || findAction?.busy} onclick={() => desktopBridge().returnToServer()}>Cancel</button>{/if}
    <span class="spacer"></span>
    {#if step === "share"}
      {#if shareAction?.leaves}<button type="button" class="button button--secondary button--main" onclick={() => void show("where")}>Use another server</button>{/if}
      {#if shareAction && !shareAction.busy}<button type="button" class="button button--primary button--main" onclick={shareAction.run}>{shareAction.label}</button>{/if}
    {:else if step !== "where" && step !== "share-tailscale"}<button type="button" class="button button--secondary button--main" disabled={busy || settingUp || findAction?.busy} onclick={back}>Back</button>{/if}
    {#if step === "find"}
      {#if findAction}<button type="button" class="button button--primary button--main" disabled={findAction.busy} onclick={findAction.run}>{#if findAction.busy}<i class="spinner" aria-hidden="true"></i>{/if}{findAction.busy ? "Connecting…" : findAction.label}</button>{/if}
    {:else if !["tailscale", "join-tailscale", "share-tailscale", "share"].includes(step)}<button id={step === "connect" ? "connect" : setsUpHere ? "set-up-this-mac" : undefined} type="button" class="button button--primary button--main" disabled={!canContinue} onclick={forward}>{#if busy || settingUp}<i class="spinner" aria-hidden="true"></i>{/if}{busy ? "Checking…" : settingUp ? "Setting up…" : canContinueSharing ? "Continue sharing" : step === "connect" || (setsUpHere && thisMac?.phase === "found" && !problem) ? "Connect" : setsUpHere ? (thisMac?.phase === "failed" || problem ? "Try again" : "Set up") : "Continue"}</button>{/if}
  </footer>
</main>

<style>
  .setup { position: fixed; inset: 0; container-type: size; background: var(--surface-1); color: var(--tone-primary); }
  .window-top-row { position: absolute; z-index: 1; inset: 0 0 auto; height: var(--window-top-row); -webkit-app-region: drag; }
  .assist-body { position: absolute; inset: var(--window-top-row) 0 var(--setup-bar-height); overflow: auto; scrollbar-gutter: stable both-edges; mask-image: linear-gradient(to bottom, transparent, #000 var(--space-4), #000 calc(100% - var(--space-5)), transparent); }
  .assist-col { width: min(var(--setup-column-width), calc(100% - 2 * var(--space-6))); margin: 0 auto; padding: clamp(var(--space-6), 9cqh, var(--setup-top-max)) 0 var(--space-6); }
  .assist-bar { position: absolute; inset: auto 0 0; height: var(--setup-bar-height); display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-6) var(--space-1); }
  .spacer { flex: 1; }
  .assist-bar .button { height: var(--button-main-height); min-width: var(--setup-button-min-width); }
  .step { animation: step-in var(--motion-enter) var(--motion-ease); }
  .step.reverse { animation-name: step-back; }
  @keyframes step-in { from { opacity: 0; transform: translateX(var(--space-4)); } }
  @keyframes step-back { from { opacity: 0; transform: translateX(calc(-1 * var(--space-4))); } }
  .mark { display: block; width: var(--setup-icon-size); height: var(--setup-icon-size); border-radius: var(--setup-icon-radius); box-shadow: var(--setup-icon-shadow); margin-bottom: var(--space-5); }
  h1 { font-size: var(--type-page-title); font-weight: var(--weight-page-title); color: var(--tone-strong); margin: 0; letter-spacing: -.01em; line-height: 1.25; }
  .lead { color: var(--tone-secondary); margin: var(--space-2) 0 0; }
  .removed { color: var(--tone-secondary); font-size: var(--type-small); margin: 0 0 var(--space-2); }
  .lead b { font-weight: var(--weight-small); color: var(--tone-primary); overflow-wrap: anywhere; }
  .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); margin-top: var(--space-6); }
  .tile { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); padding: var(--space-5); min-height: var(--setup-tile-height); border: 0; border-radius: var(--radius-lg); background: var(--surface-2); color: var(--tone-primary); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  .tile:not([aria-checked="true"], :hover, :active, [data-key]) { box-shadow: var(--page-card-lift); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .tile:hover { background: var(--surface-hover); } }
  .tile[aria-checked="true"] { background: var(--surface-selected); }
  .glyph { width: var(--setup-glyph-size); height: var(--setup-glyph-size); color: var(--tone-secondary); margin-bottom: var(--space-5); }
  .tile[aria-checked="true"] .glyph { color: var(--tone-strong); }
  .tile strong { font-size: var(--type-page-section); font-weight: var(--weight-page-section); color: var(--tone-strong); }
  .tile > span { font-size: var(--type-small); font-weight: var(--weight-small); color: var(--tone-tertiary); line-height: 1.45; }
  .tick { position: absolute; top: var(--space-4); right: var(--space-4); width: var(--setup-tick-size); height: var(--setup-tick-size); border-radius: var(--radius-pill); background: var(--button-primary-fill); color: var(--button-primary-ink); display: grid; place-items: center; opacity: 0; transform: scale(.6); transition: opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .tick svg { width: var(--setup-tick-glyph-size); height: var(--setup-tick-glyph-size); }
  .tile[aria-checked="true"] .tick { opacity: 1; transform: none; }
  form { margin-top: var(--space-6); }
  label { display: block; color: var(--tone-tertiary); font-size: var(--type-small); font-weight: var(--weight-small); margin-bottom: var(--space-2); }
  input { box-sizing: border-box; width: 100%; height: var(--button-main-height); padding: 0 var(--space-3); background: var(--surface-input); color: var(--tone-strong); border: 0; border-radius: var(--radius-md); font: inherit; font-size: var(--type-input); }
  input::placeholder { color: var(--tone-faint-words); font-style: italic; }
  input:focus { outline: var(--setup-field-focus-width) solid var(--focus-ring); outline-offset: 0; }
  input[aria-invalid="true"] { outline: var(--border-hairline) solid var(--accent-error); }
  .problem { display: flex; gap: var(--space-2); align-items: flex-start; color: var(--accent-error); font-size: var(--type-small); font-weight: var(--weight-small); margin: var(--space-2) 0 0; min-height: var(--setup-problem-height); overflow-wrap: anywhere; }
  .problem svg { width: var(--type-body); height: var(--type-body); flex: none; margin-top: var(--border-strong); }
  .problem:empty { visibility: hidden; }
  .hint { font-size: var(--type-small); font-weight: var(--weight-small); color: var(--tone-tertiary); margin: var(--space-5) 0 var(--space-2); }
  .hint:first-of-type { margin-top: var(--space-6); }
  .command { position: relative; background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-3) var(--setup-command-pad) var(--space-3) var(--space-4); font-family: var(--font-mono); font-size: var(--type-small); color: var(--tone-primary); line-height: 1.6; overflow-wrap: anywhere; }
  .copy { position: absolute; top: var(--setup-copy-inset); right: var(--setup-copy-inset); }
  .inline-link { font: inherit; color: var(--accent-text); background: none; border: 0; padding: 0; cursor: pointer; }
  .inline-link:hover { text-decoration: underline; }
  .lead code { font-family: var(--font-mono); font-size: .92em; color: var(--tone-primary); }
  .join { display: flex; align-items: center; gap: var(--space-3); width: 100%; margin-top: var(--space-3); padding: var(--space-4) var(--space-5); border: 0; border-radius: var(--radius-lg); background: none; box-shadow: inset 0 0 0 var(--border-hairline) var(--surface-2); color: var(--tone-primary); font: inherit; font-size: var(--type-row); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .join:hover { background: var(--surface-hover); } }
  .join span { flex: 1; }
  .join svg { width: 16px; height: 16px; flex: none; color: var(--tone-tertiary); }
  .disclose { margin-left: calc(-1 * var(--button-pad-x)); margin-top: var(--space-3); }
  .disclose svg { transition: transform var(--motion-base) var(--motion-ease); }
  .disclose[aria-expanded="true"] svg { transform: rotate(90deg); }
  .guide { margin-top: var(--space-2); background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-4) var(--space-5); max-height: var(--setup-guide-height); overflow: auto; }
  .guide[hidden] { display: none; }
  .guide :global(.flash) { animation: flash var(--setup-flash-duration) var(--motion-ease); border-radius: var(--radius-sm); }
  @keyframes flash { 0%, 40% { background: var(--accent-surface); } 100% { background: transparent; } }
  .progress { list-style: none; margin: var(--space-6) 0 0; padding: 0; display: grid; gap: var(--space-3); }
  .progress li { display: flex; align-items: center; gap: var(--space-3); color: var(--tone-tertiary); }
  .progress li[data-state="run"], .progress li[data-state="done"] { color: var(--tone-primary); }
  .progress li[data-state="stopped"] { color: var(--accent-error); }
  .mark-state { position: relative; display: grid; place-items: center; width: var(--setup-tick-size); height: var(--setup-tick-size); flex: none; }
  .mark-state :global(.tick) { position: static; opacity: 1; transform: none; }
  .dot { width: var(--space-2); height: var(--space-2); border-radius: var(--radius-pill); background: currentColor; opacity: .5; }
  .spinner { width: var(--type-body); height: var(--type-body); border: var(--border-strong) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: panels-spin var(--motion-loop-spin) linear infinite; }
  @media (prefers-reduced-motion: reduce) { .step, .spinner, .guide :global(.flash) { animation: none; } .tile, .tick, .disclose svg { transition: none; } }
</style>
