<script lang="ts">
  import { computer } from "./computer";
  import { onDestroy, onMount, tick } from "svelte";
  import MarkdownBlock from "../components/MarkdownBlock.svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { goBack } from "../components/office/stepBack";
  import { copyToClipboard } from "../lib/clipboard";
  import type { ServerSetupStart, ServerSetupView, TailscaleHome } from "../../../desktop/src/bridge";
  import installation from "../../../ops/mac-home/installation.md?raw";
  import { desktopBridge } from "./bridge";
  import FindHomeStep from "./FindHomeStep.svelte";
  import { ON_FORM, resultPage, type NextStep } from "./serverSetupResults";

  /**
   * Put Regular Staff on the person's server: its address and password, the progress, and how it
   * ends. Or the person runs one line on the server, and this step waits for the new home.
   * The password stays in this component, so it goes when the person leaves.
   */
  let { busy = $bindable(false), lightDown = $bindable(false), onback, oncancel }: {
    /** A setup or a connection runs, so nothing else can leave this step. */
    busy?: boolean;
    lightDown?: boolean;
    onback: () => void;
    /** Return to the server that this Mac uses now. */
    oncancel?: () => void;
  } = $props();

  const LOOK_AGAIN_MS = 4000;
  const COPIED_MS = 1200;
  const QUIET_MS = 15_000;

  type Page = "form" | "progress" | "result" | "waiting" | "choose";
  let page = $state<Page>("form");
  let address = $state("");
  let password = $state("");
  /** What the running or last setup got, for "Try again". Null when this page did not start it. */
  let given = $state.raw<ServerSetupStart | null>(null);
  let view = $state<ServerSetupView | null>(null);
  /** How the last setup ended. A new try keeps it on the screen until there is news. */
  let result = $state<ServerSetupView["result"]>(null);
  let problem = $state("");
  let connecting = $state(false);
  const running = $derived(view?.phase === "running" || view?.phase === "canceling");
  $effect(() => { busy = running || connecting; lightDown = page === "progress" && running; });

  let command = $state<string | null>(null);
  let terminal = $state(false);
  let copied = $state(false);
  let found = $state<TailscaleHome[]>([]);
  let quiet = $state(false);
  let byHand = $state(false);
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let lookTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let gone = false;
  /** Counts the searches, so that one from before Back ends. */
  let search = 0;
  let addressInput = $state<HTMLInputElement>();
  let passwordInput = $state<HTMLInputElement>();

  // The guide ships offline. Its other pages open from the public repository.
  const guide = (installation.match(/### 4\. Reach the home[\s\S]*?(?=\n### 5\.)/)?.[0] ?? "")
    .replace(/\]\((\.\.[^)]*)\)/g, (_, relative: string) =>
      `](${new URL(relative, "https://github.com/regularstaff/regular-staff/blob/main/ops/mac-home/installation.md").href})`);

  onMount(async () => {
    stopWatching = desktopBridge().onServerSetup!(follow);
    const now = await desktopBridge().serverSetup!();
    if (gone) return;
    // This page opened again while the setup went on.
    if (now.phase === "running" || now.phase === "canceling") { address = now.address; view = now; page = "progress"; }
    else if (now.phase === "ended") { address = now.address; ended(now); }
    else addressInput?.focus();
    command = await desktopBridge().serverSetupCommand!().catch(() => null);
  });
  onDestroy(() => { gone = true; clearTimeout(quietTimer); clearTimeout(lookTimer); stopWatching?.(); });

  function follow(next: ServerSetupView): void {
    view = next;
    clearTimeout(quietTimer);
    quiet = false;
    if (next.phase === "ended") { ended(next); return; }
    // The sign-in and the checks change nothing, so they show on the page that asked.
    if (next.step === null || next.step === "signing-in" || next.step === "checking") return;
    page = "progress";
    if (next.page === null) quietTimer = setTimeout(() => { quiet = true; }, QUIET_MS);
  }
  function ended(next: ServerSetupView): void {
    void desktopBridge().cancelServerSetup!(); // This page shows the end, so the app puts it away.
    result = next.result;
    byHand = false;
    if (!result) return;
    if (result.name === "done") { forgetPassword(); return; } // The app opens the home.
    if (!ON_FORM.includes(result.name)) { page = "result"; return; }
    problem = result.sentence;
    page = "form";
    if (result.name !== "unreachable") forgetPassword();
    const { name } = result;
    void tick().then(() => (name === "unreachable" ? addressInput : passwordInput)?.focus());
  }
  function forgetPassword(): void { password = ""; given = null; }

  async function setUp(start: ServerSetupStart): Promise<void> {
    if (busy) return;
    clearTimeout(lookTimer);
    copied = false;
    problem = "";
    given = start;
    try { await desktopBridge().setUpServer!(start); }
    catch { problem = "Setup could not start. Try again."; view = null; page = "form"; }
  }
  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (address.trim()) void setUp({ address, password });
  }
  async function toForm(): Promise<void> {
    forgetPassword();
    problem = "";
    byHand = false;
    page = "form";
    await tick();
    addressInput?.focus();
    addressInput?.select();
  }
  async function run(next: NextStep): Promise<void> {
    if (busy) return;
    if (next === "connect") { await connect(result?.origin ?? ""); return; }
    if (next === "terminal") { await toForm(); terminal = true; return; }
    if (next === "form" || !given) { await toForm(); return; }
    await setUp(next === "accept" ? { ...given, acceptedKey: $state.snapshot(result?.key) } : given);
  }

  async function connect(origin: string): Promise<boolean> {
    connecting = true;
    problem = "";
    try {
      const result = await desktopBridge().useServerAddress(origin);
      if (!result.ok) problem = result.problem;
      return result.ok;
    } catch { problem = "The app could not connect. Try again."; return false; }
    finally { connecting = false; }
  }

  async function copy(): Promise<void> {
    if (!command || copied) return;
    if (!await copyToClipboard(command)) { problem = "The command could not be copied. Select it and copy it."; return; }
    problem = "";
    copied = true;
    lookTimer = setTimeout(() => { copied = false; forgetPassword(); page = "waiting"; void look(++search); }, COPIED_MS);
  }
  /** Connect by itself only to the one home that is certainly new. */
  async function look(own: number, notMine: string[] = []): Promise<void> {
    const answer = await desktopBridge().findNewServer!(notMine).catch(() => null);
    if (gone || own !== search) return;
    if (answer?.homes.length) {
      if (answer.certain && await connect(answer.homes[0]!.address)) return;
      problem = "";
      found = answer.homes;
      page = "choose";
    } else lookTimer = setTimeout(() => void look(own), LOOK_AGAIN_MS);
  }
  /** An older home can wake up before the new one is ready. */
  function noneIsMine(): void { page = "waiting"; void look(++search, found.map(home => home.address)); }
  function stopWaiting(): void { search += 1; clearTimeout(lookTimer); problem = ""; page = "form"; terminal = true; }

  const step = $derived(view?.step ?? null);
  const rows = $derived.by(() => {
    const joins = view?.joinsTailscale === true;
    const names = ["Signing in", "Installing", ...(joins ? ["Adding it to your Tailscale"] : []), "Signing out. No password is kept."];
    const at = step === null || step === "signing-in" ? 0 : step === "signing-out" ? names.length - 1 : joins ? 2 : 1;
    return names.map((name, index) => ({ name, state: index < at ? "done" as const : index === at ? "runs" as const : "waits" as const, asks: joins && index === 2 }));
  });
</script>

{#snippet back()}
  {#if oncancel}<button type="button" class="button button--secondary" disabled={busy} onclick={oncancel}>Cancel</button>{/if}
{/snippet}
{#snippet cancelSetup()}
  <button type="button" class="button button--secondary" disabled={view?.phase === "canceling"} onclick={() => void desktopBridge().cancelServerSetup!()}>{view?.phase === "canceling" ? "Canceling…" : "Cancel"}</button>
{/snippet}

{#if page === "progress"}
  <OfficeStep name="server-progress" title="Setting up your server.">
    <div role="status">
      {#each rows as row (row.name)}
        <OfficeLine state={row.state}>{row.name}{#if row.asks && view?.page}<button type="button" class="button button--secondary open" onclick={() => void desktopBridge().openServerSetupPage!()}>Open</button>{/if}</OfficeLine>
        {#if row.asks && view?.page}<p class="under">{view.page === "https" ? `Turn on HTTPS in Tailscale. This ${computer} needs it to open your server.` : "Confirm in Tailscale that this server is yours."}</p>{/if}
      {/each}
    </div>
    {#if quiet}<p class="under" role="status">Still at work. This can take a few minutes.</p>{/if}
    {#snippet buttons()}{@render cancelSetup()}{/snippet}
  </OfficeStep>
{:else if page === "result" && result}
  {@const shown = resultPage(result, command !== null, given?.password === "")}
  {@const hidden = result.name === "home-exists" && !result.origin}
  {@const details = result.key ? `${result.key.address} ${result.key.fingerprint}` : result.detail}
  {#key result}<OfficeStep name="server-result" title={shown.title} onback={busy ? undefined : () => void toForm()}>
    <p class="result" role="alert">{problem || (hidden ? `Regular Staff is already on this server, but this ${computer} cannot see it in Tailscale.` : result.sentence)}</p>
    {#if hidden}
      <button type="button" class="office-link" aria-expanded={byHand} aria-controls="by-hand" onclick={() => byHand = !byHand}>How to finish by hand</button>
      <div id="by-hand" class="guide" hidden={!byHand}><MarkdownBlock text={guide} /></div>
    {/if}
    {#if details}<details><summary class="office-link">Details</summary><code>{details}</code></details>{/if}
    {#snippet buttons()}
      <button type="button" class="button button--primary" disabled={busy} onclick={() => void run(shown.main.next)}>{connecting ? "Connecting…" : running && shown.main.next === "again" ? "Checking…" : shown.main.label}</button>
      {#if running}{@render cancelSetup()}
      {:else if shown.second}{@const second = shown.second}<button type="button" class="button button--secondary" disabled={busy} onclick={() => void run(second.next)}>{second.label}</button>{/if}
    {/snippet}
  </OfficeStep>{/key}
{:else if page === "waiting"}
  <OfficeStep name="server-waiting" title="Setting up your server." onback={connecting ? undefined : stopWaiting}>
    <div role="status"><OfficeLine state="runs">{connecting ? "Connecting to your server" : "Waiting for your server"}</OfficeLine></div>
    {#snippet buttons()}{@render back()}{/snippet}
  </OfficeStep>
{:else if page === "choose"}
  <FindHomeStep {found} bind:connecting onpass={noneIsMine} onback={stopWaiting} {oncancel} />
{:else}
  <OfficeStep name="server" title="Put Regular Staff on your server." lead="Your provider gave you its address and password." onback={busy ? undefined : onback}>
    <form id="server-form" onsubmit={submit}>
      <label>Address<input bind:this={addressInput} bind:value={address} oninput={() => problem = ""} disabled={running} spellcheck="false" autocomplete="off" aria-describedby="server-problem" /></label>
      <label>Password<input type="password" bind:this={passwordInput} bind:value={password} oninput={() => problem = ""} disabled={running} autocomplete="off" aria-describedby="server-key server-problem" /></label>
      <p class="hint" id="server-key">No password? Leave it empty to use the SSH key of this {computer}.</p>
      <div id="server-problem">{#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}</div>
    </form>
    {#if terminal && command && !running}
      <div class="command"><code>{command}</code><button type="button" class="button button--secondary" onclick={() => void copy()}>{copied ? "Copied" : "Copy"}</button></div>
    {/if}
    {#snippet buttons()}
      <button type="submit" form="server-form" class="button button--primary" disabled={busy || !address.trim()}>{running ? "Signing in…" : "Set up"}</button>
      {#if running}{@render cancelSetup()}{:else}{@render back()}{/if}
      {#if command && !terminal && !running}<button type="button" class="office-link" onclick={() => terminal = true}>Rather use a terminal?</button>{/if}
    {/snippet}
  </OfficeStep>
{/if}

<style>
  form { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3) var(--space-2); }
  label { display: grid; gap: 6px; color: var(--tone-secondary); font-size: var(--type-small); }
  input { box-sizing: border-box; min-width: 0; width: 100%; height: 42px; padding: 0 14px; border: 0; border-radius: var(--radius-md); background: var(--surface-1); color: var(--tone-strong); font: 14px var(--font-ui); }
  input:focus { outline: 2px solid var(--focus-ring); }
  .hint, #server-problem { grid-column: 1 / -1; margin: 0; }
  .hint { color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
  #server-problem:empty { display: none; }
  .open { margin-left: var(--space-3); }
  .under { margin: 0 0 var(--space-1) 28px; color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
  .result { overflow-wrap: anywhere; margin: 0; color: var(--tone-primary); font-size: 16px; line-height: 24px; text-wrap: pretty; }
  summary { list-style: none; cursor: pointer; }
  summary::-webkit-details-marker { display: none; }
  code { display: block; font: 12.5px/20px var(--font-mono); overflow-wrap: anywhere; }
  .command { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-4); padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4); border-radius: var(--radius-lg); background: var(--surface-1); color: var(--tone-strong); }
  .command code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: all; }
  .guide { margin-top: var(--space-2); padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--surface-1); }
</style>
