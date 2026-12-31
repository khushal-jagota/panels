<script lang="ts">
  import { computer } from "./computer";
  import { onMount, onDestroy, tick } from "svelte";
  import { desktopBridge } from "./bridge";
  import Office from "../components/office/Office.svelte";
  import OfficeCards from "../components/office/OfficeCards.svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import HelloStep from "../components/office/HelloStep.svelte";
  import { helloLight } from "../components/office/helloLight.svelte";
  import { goBack } from "../components/office/stepBack";
  import TailscaleStep, { tailscaleStepNeeded } from "./TailscaleStep.svelte";
  import FindHomeStep from "./FindHomeStep.svelte";
  import ServerSetupStep from "./ServerSetupStep.svelte";
  import ShareHomeStep from "./ShareHomeStep.svelte";
  import { HOME_INSTALL_STEPS } from "../../../desktop/src/this_computer/install_steps";
  import type { HomeSharingStart, ThisMacSetupView } from "../../../desktop/src/bridge";

  type Step = "hello" | "where" | "this-mac" | "tailscale" | "server" | "join-tailscale" | "find" | "address" | "share-tailscale" | "share" | "this-mac-too";
  let step = $state<Step>("where");
  // Setup shows nothing until it knows its first step.
  let starting = $state(true);
  let stored = $state<string | null>(null);
  // The app came here because the owner removed this Mac on the Devices list.
  const removed = location.hash === "#removed";
  let picked = $state<string | null>(null);
  let busy = $state(false);

  // Only the first start of the app says hello.
  let saysHello = $state(false);
  const light = helloLight(() => step === "hello");

  // Set when Add iPhone or Add a machine sent the person here to share the home on this Mac.
  let sharing = $state<HomeSharingStart | null>(null);
  let canStopSharing = $state(true);
  let finding = $state(false);
  // Cancel returns to the server, which a running or part-done sharing cannot.
  const canCancel = $derived(stored !== null && canStopSharing);

  /** What setting up this Mac shows over the step that asked. A new try keeps it until there is news. */
  let thisMac = $state<{ page: "progress" | "found" | "stopped"; view: ThisMacSetupView } | null>(null);
  let settingUp = $state(false);
  let macTooOld = $state(false);
  let serverBusy = $state(false);
  let serverRuns = $state(false);
  let stopWatching: (() => void) | undefined;
  /** One line for each step. A join of a home elsewhere reports no steps of its own. */
  const progressLines = $derived(["Downloading", "Checking the download", ...(step === "this-mac-too" ? [`Connecting this ${computer}`]
    : HOME_INSTALL_STEPS.map(line => line === "Connecting this computer." ? `Connecting this ${computer}` : line.replace(/\.$/, "")))]);
  function progressAt(view: ThisMacSetupView): number {
    if (view.phase === "done") return progressLines.length;
    if (view.step === "install") return 2 + (view.detail ? HOME_INSTALL_STEPS.indexOf(view.detail) : 0);
    return view.step === "unpack" ? 1 : 0;
  }
  const QUIET_MS = 15_000;
  let quiet = $state(false);
  let quietTimer: ReturnType<typeof setTimeout> | undefined;

  let address = $state("");
  let problem = $state("");
  // The home on this Mac answered, but its sharing did not finish. The main button continues it.
  let canContinueSharing = $state(false);
  let input = $state<HTMLInputElement>();

  onMount(async () => {
    stopWatching = desktopBridge().onThisMacSetup?.(view => { follow(view); });
    const [address, view, share, server, asks] = await Promise.all([
      desktopBridge().storedServerAddress(),
      desktopBridge().thisMacSetup!(),
      desktopBridge().homeSharingStart!(),
      desktopBridge().serverSetup!(),
      desktopBridge().thisMacQuestion!(),
    ]);
    stored = address;
    macTooOld = view.mac_too_old === true;
    sharing = share;
    if (asks) step = "this-mac-too";
    if (sharing?.rename) step = "share";
    else if (sharing) step = await tailscaleStepNeeded() ? "share-tailscale" : "share";
    // Setup that is still running when this page opens again picks up where it is.
    else if (view.phase === "running") { settingUp = true; showProgress(view); void run(); }
    else if (server.phase !== "idle") step = "server";
    else if (address === null && !removed) { saysHello = true; step = "hello"; }
    starting = false;
  });
  onDestroy(() => { clearTimeout(quietTimer); stopWatching?.(); });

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
    try { view = await (step === "this-mac-too" ? desktopBridge().joinThisMac!() : desktopBridge().setUpThisMac!()); }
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
  /** "Should agents work on this Mac too?" The home then goes on. */
  async function answerThisMac(answer: string): Promise<void> {
    picked = answer;
    if (answer === "yes") await setUpThisMac();
    else await desktopBridge().leaveThisMac!().catch(() => { picked = null; });
  }
  function askThisMac(): void { step = "this-mac-too"; }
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
      const result = await desktopBridge().useServerAddress(to, continueSharing, step === "address");
      if (!result.ok && result.rename) {
        sharing = { purpose: "rename", resuming: false, rename: result.rename };
        thisMac = null;
        step = "share";
      } else if (result.ok && result.asksThisMac) askThisMac();
      else if (!result.ok) {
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
    if (event.key !== "Escape" || step === "this-mac-too" || !canCancel || busy || settingUp || serverBusy || finding) return;
    event.preventDefault();
    cancel();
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
  <!-- The first step decides the light, so the office waits for it. -->
  {#if !starting}
  <Office lightDown={!light.up || serverRuns || settingUp && thisMac?.page === "progress"}>
    {#if thisMac?.page === "progress"}
      {@const view = thisMac.view}
      {@const at = progressAt(view)}
      <OfficeStep name="progress" title={`Setting up this ${computer}.`}>
        <div role="status">
          {#each progressLines as line, index (line)}
            <OfficeLine state={index < at ? "done" : index === at ? "runs" : "waits"}>{line}{#if index === 0 && at === 0 && view.size}<span class="now">{Math.round(view.downloaded / 1_000_000)} of {Math.round(view.size / 1_000_000)} MB</span>{/if}</OfficeLine>
          {/each}
        </div>
        {#if view.phase === "done"}<p class="quiet" role="status">Opening Regular Staff.</p>
        {:else if view.no_connection}<p class="quiet" role="status">No connection. The download goes on when it is back.</p>
        {:else if quiet}<p class="quiet" role="status">Still at work. This can take a few minutes.</p>{/if}
        {#if view.kept_command_note}<p class="kept">{view.kept_command_note}</p>{/if}
      </OfficeStep>
    {:else if thisMac?.page === "found"}
      {@const view = thisMac.view}
      <OfficeStep name="found" title={view.moved ? "It has moved." : "It is already there."} onback={busy || settingUp ? undefined : toWhere}>
        {#if problem}{@render problemText(problem)}{:else}<p class="result">{view.moved ? `Regular Staff moved from this ${computer} to ${view.address}.` : `Regular Staff already runs on this ${computer}.`}</p>{/if}
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={busy || settingUp} onclick={() => problem && !canContinueSharing && !view.moved ? void setUpThisMac() : void connect(view.address ?? "")}>{busy || settingUp ? "Checking…" : canContinueSharing ? "Continue sharing" : problem && !view.moved ? "Try again" : "Connect to it"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if thisMac?.page === "stopped"}
      {@const view = thisMac.view}
      <OfficeStep name="stopped" title="Setup stopped." onback={settingUp || step === "this-mac-too" ? undefined : toWhere}>
        {@render problemText(view.problem)}
        {#if view.homeOff}
          <a class="office-link" href="https://github.com/regularstaff/regular-staff/blob/main/ops/mac-home/installation.md#install-with-one-command" target="_blank" rel="noreferrer">Open the install command</a>
        {/if}
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={settingUp} onclick={() => void setUpThisMac()}>{settingUp ? "Checking…" : "Try again"}</button>
          {#if step === "this-mac-too"}<button type="button" class="button button--secondary" disabled={settingUp} onclick={() => void answerThisMac("no")}>Continue without it</button>
          {:else}{@render cancelButton()}{/if}
        {/snippet}
      </OfficeStep>
    {:else if step === "hello"}
      <HelloStep lit={light.up} onnext={() => { step = "where"; }} />
    {:else if step === "where"}
      <OfficeStep name="where" wide onback={saysHello && !busy && !settingUp ? () => { step = "hello"; } : undefined} title="Where should Regular Staff live?"
        lead={removed ? `This ${computer} was removed from your Regular Staff. It erased what it kept.` : stored !== null ? `Connected to ${stored}` : undefined}>
        <OfficeCards {picked} onpick={place => void pick(place)} cards={[
          { value: "mac", pictures: ["mac"], title: `This ${computer}`, off: macTooOld, line: macTooOld ? "This needs macOS 15 or newer." : `It works while this ${computer} is awake.` },
          { value: "server", pictures: ["server", "mac"], title: `My server + this ${computer}`, line: "It works day and night." },
        ]} />
        <button type="button" class="office-link" disabled={busy || settingUp} onclick={() => void joinExisting()}>I already use Regular Staff on another computer</button>
        {#snippet buttons()}{@render cancelButton()}{/snippet}
      </OfficeStep>
    {:else if step === "this-mac"}
      <OfficeStep name="this-mac" title={`Set up Regular Staff on this ${computer}.`} lead={`This ${computer} then uses the new Regular Staff, and leaves the one that it uses now.`} onback={settingUp ? undefined : toWhere}>
        {#snippet buttons()}
          <button type="button" class="button button--primary" disabled={settingUp} onclick={() => void setUpThisMac()}>{settingUp ? "Checking…" : "Set up"}</button>
          {@render cancelButton()}
        {/snippet}
      </OfficeStep>
    {:else if step === "this-mac-too"}
      <OfficeStep name="this-mac-too" wide title={`Should agents work on this ${computer} too?`}>
        <OfficeCards {picked} onpick={answer => void answerThisMac(answer)} cards={[
          { value: "yes", pictures: ["mac"], title: "Yes", line: "They can use its apps and files." },
          { value: "no", pictures: ["server"], title: "No", line: "They stay on your server." },
        ]} />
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
      <FindHomeStep bind:connecting={finding} onasks={askThisMac} onaddress={() => void enterAddress()} onback={toWhere} oncancel={canCancel ? cancel : undefined} />
    {:else if step === "server"}
      <ServerSetupStep bind:busy={serverBusy} bind:lightDown={serverRuns} onback={toWhere} oncancel={canCancel ? cancel : undefined} />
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
  {/if}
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
</style>
