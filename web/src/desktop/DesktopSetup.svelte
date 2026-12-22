<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { copyToClipboard } from "../lib/clipboard";
  import { COPIED_MARK_MS } from "../lib/copiedMark";
  import { desktopBridge } from "./bridge";
  import MarkdownBlock from "../components/MarkdownBlock.svelte";
  import TailscaleStep, { tailscaleStepNeeded } from "./TailscaleStep.svelte";
  import FindHomeStep, { canFindHome } from "./FindHomeStep.svelte";
  import ShareHomeStep from "./ShareHomeStep.svelte";
  import Office from "../components/office/Office.svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { goBack } from "../components/office/stepBack";
  import type { HomeSharingStart } from "../../../desktop/src/bridge";
  import installation from "../../../ops/mac-home/installation.md?raw";
  import type { ThisMacSetupView } from "../../../desktop/src/bridge";

  type Step = "where" | "tailscale" | "join-tailscale" | "find" | "have" | "install" | "connect" | "share-tailscale" | "share";
  let step = $state<Step>("where");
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
  let guideHost = $state<HTMLDivElement>();
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let guideObserver: MutationObserver | undefined;
  let finding = $state(false);
  // Set when Add iPhone or Add a machine sent the person here to share the home on this Mac.
  let sharing = $state<HomeSharingStart | null>(null);
  let canStopSharing = $state(true);
  // Setup shows nothing until it knows whether it opened for sharing.
  let starting = $state(true);
  // Cancel returns to the server, which a running or part-done sharing cannot.
  const canCancel = $derived(stored !== null && canStopSharing);
  // The address form opened from the find step, so Back returns there.
  let addressFromFind = $state(false);
  const findOffered = canFindHome();
  let thisMac = $state<ThisMacSetupView | null>(null);
  let stopWatching: (() => void) | undefined;
  // After "done" the app opens the new home, so the page stays as it is until then.
  let installing = $state(false);
  const settingUp = $derived(thisMac?.phase === "running" || installing);
  // An app before bridge version 6 cannot set up this Mac, and shows the install command instead.
  const canSetUpHere = desktopBridge().setUpThisMac !== undefined;
  const setsUpHere = $derived(step === "install" && place === "local" && canSetUpHere);
  const command = installation.match(/<!-- panels-desktop-install-command -->\s*```sh\s*\n([\s\S]*?)\n```/)?.[1].trim() ?? "";
  // The guide ships offline. Supporting pages open from the official public product repository.
  const guide = installation.replace(/\]\((\.\.[^)]*)\)/g, (_, relative: string) =>
    `](${new URL(relative, "https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md").href})`);
  const canContinue = $derived(!busy && !settingUp && (step === "where" ? place !== null : step === "have" ? have !== null : step === "connect" ? address.trim().length > 0 : true));
  const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

  onMount(async () => {
    stopWatching = desktopBridge().onThisMacSetup?.(view => { follow(view); });
    [stored, local, thisMac, sharing] = await Promise.all([
      desktopBridge().storedServerAddress(),
      desktopBridge().localServerAddress(),
      desktopBridge().thisMacSetup?.() ?? null,
      desktopBridge().homeSharingStart?.() ?? null,
    ]);
    if (sharing) step = await tailscaleStepNeeded() ? "share-tailscale" : "share";
    // Setup that is still running when this page opens again picks up where it is.
    else if (thisMac?.phase === "running") { place = "local"; have = "no"; step = "install"; void setUpThisMac(); }
    starting = false;
  });
  onDestroy(() => { clearTimeout(copyTimer); guideObserver?.disconnect(); stopWatching?.(); });

  function choosePlace(value: "local" | "remote"): void {
    if (place !== value) have = null;
    place = value;
  }
  async function show(value: Step, back = false): Promise<void> {
    if (back) goBack(() => { step = value; });
    else step = value;
    clearProblem();
    if (value === "connect" && !back) address = place === "local" ? local : stored?.startsWith("https:") ? stored : "";
    await tick();
    if (value === "connect") { input?.focus(); input?.select(); }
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
  function follow(view: ThisMacSetupView): void {
    installing = view.phase === "running" || installing && view.phase === "done";
    thisMac = view;
  }
  async function setUpThisMac(): Promise<void> {
    // After a problem the server that answered may have gone, so the next press checks again.
    if (thisMac?.phase === "found" && thisMac.address && (!problem || canContinueSharing)) {
      address = thisMac.address;
      await connect();
      return;
    }
    clearProblem();
    try { follow(await desktopBridge().setUpThisMac!()); }
    catch (error) { follow({ downloaded: 0, size: null, detail: null, address: null, kept_command_note: null, step: null, phase: "failed", problem: error instanceof Error ? error.message : "Setup could not start. Try again." }); }
  }
  function back(): void {
    if (busy || settingUp || finding) return;
    if (step === "connect" && addressFromFind) { addressFromFind = false; void show("find", true); return; }
    void show(step === "tailscale" || step === "join-tailscale" || step === "find" || step === "have" ? "where" : step === "install" ? "have" : have === "no" ? "install" : "have", true);
  }
  function keyboard(event: KeyboardEvent): void {
    if (busy || settingUp || finding) return;
    if (event.key === "Escape" && canCancel) { event.preventDefault(); cancel(); }
  }
  function cancel(): void { void desktopBridge().returnToServer(); }
  function tileKeys(event: KeyboardEvent, index: number): void {
    if (event.key === "Enter") { event.preventDefault(); forward(); return; }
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
      if (place === "remote" && !/^https:\/\//i.test(address.trim())) {
        problem = "Enter the Tailscale HTTPS address, including https://.";
      } else {
        const result = await desktopBridge().useServerAddress(address, continueSharing);
        if (!result.ok) {
          problem = result.problem;
          canContinueSharing = result.canContinueSharing === true;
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

{#snippet main(label: string, id?: string)}
  <button {id} type="button" class="button button--primary" disabled={!canContinue} onclick={forward}>{busy ? "Checking…" : label}</button>
  {#if canCancel}<button type="button" class="button button--secondary" disabled={busy || settingUp} onclick={cancel}>Cancel</button>{/if}
{/snippet}

<div data-desktop-setup>
  <Office lightDown={settingUp}>
    {#if starting}<!-- Nothing yet: setup may have opened for sharing. -->
    {:else if step === "where"}
      <OfficeStep name="where" wide title={stored !== null ? "Change server" : "Where does Regular Staff run?"}>
        {#snippet lead()}{#if removed}This Mac was removed from your Regular Staff. It erased what it kept.{:else if stored !== null}Connected to {stored}{:else}This app can set up Regular Staff on this Mac, or open it on another machine.{/if}{/snippet}
            <div class="tiles" role="radiogroup" aria-label="Your choice">
              {#each ["local", "remote"] as value, index}
                <button type="button" class="tile" role="radio" aria-checked={place === value} tabindex={place === value || (place === null && index === 0) ? 0 : -1}
                  onclick={() => choosePlace(value as "local" | "remote")} ondblclick={() => { choosePlace(value as "local" | "remote"); forward(); }} onkeydown={event => tileKeys(event, index)}>
                  <svg class="glyph" aria-hidden="true" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
                    {#if value === "local"}<rect x="5" y="6" width="18" height="12.5" rx="1.75" /><path d="M2.5 22h23" />{:else}<rect x="4" y="5" width="20" height="7" rx="1.75" /><rect x="4" y="16" width="20" height="7" rx="1.75" /><path d="M8.5 8.5h.01M8.5 19.5h.01" stroke-width="2.2" stroke-linecap="round" />{/if}
                  </svg>
                  <strong>{value === "local" ? "On this Mac" : "On another machine"}</strong><span>{value === "local" ? "Keep this Mac on while work continues." : "Connect over Tailscale to a Linux or Apple Silicon home."}</span>
                </button>
              {/each}
            </div>
        {#if findOffered}<button type="button" class="office-link" disabled={busy} onclick={joinExisting}>I already use Regular Staff on another computer</button>{/if}
        {#snippet buttons()}{@render main("Continue")}{/snippet}
      </OfficeStep>
    {:else if step === "tailscale"}
      <TailscaleStep name="tailscale" purpose="server" onready={() => void show("have")} onback={back} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "join-tailscale"}
      <TailscaleStep name="join-tailscale" purpose="join" onready={() => void show("find")} onback={back} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "share-tailscale"}
      <TailscaleStep name="share-tailscale" purpose="share" onready={() => void show("share")} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "share" && sharing}
      <ShareHomeStep purpose={sharing.purpose} resuming={sharing.resuming} bind:canCancel={canStopSharing} oncancel={cancel} />
    {:else if step === "find"}
      <FindHomeStep bind:connecting={finding} onseparate={() => void show("where", true)} onaddress={enterAddress} onback={back} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "have"}
      <OfficeStep name="have" wide title={`Is Regular Staff already on ${place === "local" ? "this Mac" : "that machine"}?`} onback={busy || settingUp ? undefined : back}>
            <div class="tiles" role="radiogroup" aria-label="Your choice">
              {#each ["yes", "no"] as value, index}
                <button type="button" class="tile" role="radio" aria-checked={have === value} tabindex={have === value || (have === null && index === 0) ? 0 : -1}
                  onclick={() => have = value as "yes" | "no"} ondblclick={() => { have = value as "yes" | "no"; forward(); }} onkeydown={event => tileKeys(event, index)}>
                  <svg class="glyph" aria-hidden="true" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    {#if value === "yes"}<path d="M12 16a4.5 4.5 0 006.4 0l3.6-3.6a4.5 4.5 0 00-6.4-6.4l-1.2 1.2M16 12a4.5 4.5 0 00-6.4 0L6 15.6a4.5 4.5 0 006.4 6.4l1.2-1.2" />{:else}<path d="M14 4.5v13M8.5 12l5.5 5.5 5.5-5.5M5 23h18" />{/if}
                  </svg>
                  <strong>{value === "yes" ? "Yes, connect to it" : "No, install it"}</strong><span>{value === "yes" ? "The server address is required." : place === "local" && canSetUpHere ? "This app sets it up for you." : "One command installs the server and machine code."}</span>
                </button>
              {/each}
            </div>
        {#snippet buttons()}{@render main("Continue")}{/snippet}
      </OfficeStep>
    {:else if setsUpHere}
      <OfficeStep name="install" title={settingUp ? "Setting up this Mac." : "Set up Regular Staff on this Mac"} onback={busy || settingUp ? undefined : back}>
        {#snippet lead()}{#if thisMac?.phase === "found"}Regular Staff already runs on this Mac, at {thisMac.address}. Connect to it.{:else}The app downloads Regular Staff and starts it on this Mac. It keeps running when you close the app, and starts again when you log in.{/if}{/snippet}
        {#if thisMac && thisMac.phase !== "idle" && thisMac.phase !== "found"}
          <div role="status">
            {#each [["download", thisMac.size ? `Downloading Regular Staff (${megabytes(thisMac.downloaded)} of ${megabytes(thisMac.size)})` : "Downloading Regular Staff"], ["unpack", "Checking the download"], ["install", thisMac.detail ? `Installing: ${thisMac.detail}` : "Installing and starting Regular Staff"]] as [key, label], index}
              {@const at = ["download", "unpack", "install"].indexOf(thisMac.step ?? "")}
              <div data-progress={key}><OfficeLine state={thisMac.phase === "done" || index < at ? "done" : index === at ? (thisMac.phase === "failed" ? "stopped" : "runs") : "waits"}>{label}</OfficeLine></div>
            {/each}
            {#if thisMac.kept_command_note}<p class="hint">{thisMac.kept_command_note}</p>{/if}
          </div>
        {/if}
        {#if problem || thisMac?.phase === "failed"}<p class="office-problem" role="alert">{problem || thisMac?.problem}</p>{/if}
        {#snippet buttons()}{#if !settingUp}{@render main(canContinueSharing ? "Continue sharing" : thisMac?.phase === "found" && !problem ? "Connect" : thisMac?.phase === "failed" || problem ? "Try again" : "Set up", "set-up-this-mac")}{/if}{/snippet}
      </OfficeStep>
    {:else if step === "install"}
      <OfficeStep name="install" title={`Install Regular Staff on ${place === "local" ? "this Mac" : "the other machine"}`} onback={back}>
            <p class="hint">{place === "local" ? "Run this command in Terminal:" : "Run this command on that machine:"}</p>
            <div class="command"><span>{command}</span><button type="button" class="button button--ghost copy" onclick={copy}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" /><path d="M3 10.5V4a1 1 0 011-1h6.5" /></svg>{copied ? "Copied" : "Copy"}</button></div>
            {#if copyProblem}<p class="problem" role="alert">{copyProblem}</p>{/if}
            <p class="hint">{#if place === "local"}The installer prints the server’s address when it is ready.{:else}Set up trusted access through Tailscale. Follow <button type="button" class="inline-link" onclick={openGuideAtStepFour}>step 4 of the guide</button> before the next step.{/if}</p>
            <button type="button" class="office-link" aria-expanded={guideOpen} aria-controls="guide" onclick={() => guideOpen = !guideOpen}>
              Installation guide
            </button>
            <div id="guide" class="guide" hidden={!guideOpen} bind:this={guideHost}><MarkdownBlock text={guide} /></div>
        {#snippet buttons()}{@render main("Continue")}{/snippet}
      </OfficeStep>
    {:else}
      <OfficeStep name="connect" title="Connect to the server" onback={busy || settingUp ? undefined : back}>
        {#snippet lead()}{#if have === "no"}{#if place === "local"}Use the address the installer printed.{:else}Use the address from <code>tailscale serve status</code>.{/if}{:else}{place === "local" ? "This is the default address for a server on this Mac." : "Use the server’s Tailscale HTTPS address."}{/if}{/snippet}
            <form id="address-form" onsubmit={event => { event.preventDefault(); void connect(); }}>
              <label for="address">{place === "local" ? "Local server address" : "Tailscale HTTPS address"}</label>
              <input id="address" bind:this={input} bind:value={address} oninput={clearProblem} placeholder={place === "local" ? local : "https://machine.tailnet.ts.net"} spellcheck="false" autocomplete="url" disabled={busy} aria-invalid={problem ? "true" : undefined} aria-describedby={problem ? "problem" : undefined} />
              <p id="problem" class="problem" role="alert">{#if problem}<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v3.75M8 11h.01" /></svg><span>{problem}</span>{/if}</p>
            </form>
        {#snippet buttons()}{@render main(canContinueSharing ? "Continue sharing" : "Connect", "connect")}{/snippet}
      </OfficeStep>
    {/if}
  </Office>
</div>

<style>
  .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
  .tile { position: relative; font: inherit; display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); padding: var(--space-5); min-height: var(--setup-tile-height); border: 0; border-radius: var(--radius-lg); background: var(--surface-1); color: var(--tone-primary); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  .tile:not([aria-checked="true"], :hover, :active, [data-key]) { box-shadow: var(--page-card-lift); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .tile:hover { background: var(--surface-hover); } }
  .tile[aria-checked="true"] { background: var(--surface-selected); }
  .glyph { width: var(--setup-glyph-size); height: var(--setup-glyph-size); color: var(--tone-secondary); margin-bottom: var(--space-5); }
  .tile[aria-checked="true"] .glyph { color: var(--tone-strong); }
  .tile strong { font-size: var(--type-page-section); font-weight: var(--weight-page-section); color: var(--tone-strong); }
  .tile > span { font-size: var(--type-small); font-weight: var(--weight-small); color: var(--office-card-secondary); line-height: 1.45; }
  label { display: block; color: var(--tone-tertiary); font-size: var(--type-small); font-weight: var(--weight-small); margin-bottom: var(--space-2); }
  input { box-sizing: border-box; width: 100%; height: var(--button-main-height); padding: 0 var(--space-3); background: var(--surface-input); color: var(--tone-strong); border: 0; border-radius: var(--radius-md); font: inherit; font-size: var(--type-input); }
  input::placeholder { color: var(--tone-faint-words); font-style: italic; }
  input:focus { outline: var(--setup-field-focus-width) solid var(--focus-ring); outline-offset: 0; }
  input[aria-invalid="true"] { outline: var(--border-hairline) solid var(--accent-error); }
  .problem { display: flex; gap: var(--space-2); align-items: flex-start; color: var(--accent-error); font-size: var(--type-small); font-weight: var(--weight-small); margin: var(--space-2) 0 0; min-height: var(--setup-problem-height); overflow-wrap: anywhere; }
  .problem svg { width: var(--type-body); height: var(--type-body); flex: none; margin-top: var(--border-strong); }
  .problem:empty { visibility: hidden; }
  .hint { font-size: var(--type-small); font-weight: var(--weight-small); color: var(--tone-tertiary); margin: var(--space-5) 0 var(--space-2); }
  .hint:first-of-type { margin-top: 0; }
  .command { position: relative; background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-3) var(--setup-command-pad) var(--space-3) var(--space-4); font-family: var(--font-mono); font-size: var(--type-small); color: var(--tone-primary); line-height: 1.6; overflow-wrap: anywhere; }
  .copy { position: absolute; top: var(--setup-copy-inset); right: var(--setup-copy-inset); }
  .inline-link { font: inherit; color: inherit; text-decoration: underline; background: none; border: 0; padding: 0; cursor: pointer; }
  .guide { margin-top: var(--space-2); background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); padding: var(--space-4) var(--space-5); max-height: var(--setup-guide-height); overflow: auto; }
  .guide[hidden] { display: none; }
  .guide :global(.flash) { animation: flash var(--setup-flash-duration) var(--motion-ease); border-radius: var(--radius-sm); }
  @keyframes flash { 0%, 40% { background: var(--accent-surface); } 100% { background: transparent; } }
  @media (prefers-reduced-motion: reduce) { .guide :global(.flash) { animation: none; } .tile { transition: none; } }
</style>
