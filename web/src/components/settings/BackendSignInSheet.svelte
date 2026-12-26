<script module lang="ts">
  import type { BackendSnapshot, ConversationBackendKey } from "../../lib/conversation/wire";
  /** The label names the account too while its program has several. */
  export type SheetBackend = { key: ConversationBackendKey; label: string; canAddAccount?: boolean; providerCanListLogin?: boolean; signOutWarning?: string };
  export type SheetChoice = { machineId: string; name: string; available: boolean; snapshot: BackendSnapshot };
  /** What a read before the sign-in found: the machine to sign in, or why nobody can sign in. */
  export type SheetReading = { choice: SheetChoice } | { problem: string; canTryAgain: boolean };
</script>

<script lang="ts">
  /* One sheet signs a backend in, out, or in with another account on each ticked machine in
   * turn. Every step names its machine, so a person approving a code knows which machine it
   * signs in. A sheet that goes away, in any way, stops: no waiting machine is touched, and a
   * sign-in still in progress is cancelled. */
  import { onDestroy } from "svelte";
  import Button from "../Button.svelte";
  import BackendSignInBlock from "../conversation/BackendSignInBlock.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";
  import { replacingScreens } from "../../lib/updates/handoff";
  import { signInIsPending } from "../../lib/conversation/backendSignIn";
  import {
    BackendSignInSheet,
    type SheetAction,
    type SheetMachine,
    type SheetPorts,
    type SheetState,
    type SheetStep
  } from "../../lib/conversation/backendSignInSheet";

  let { ports }: { ports: SheetPorts } = $props();
  let frame: SettingsSheet;
  let backend = $state<SheetBackend | null>(null);
  let action = $state<SheetAction>("sign_in");
  let choices = $state<SheetChoice[]>([]);
  let ticked = $state<Record<string, boolean>>({});
  let progress = $state<SheetState | null>(null);
  let sheet: BackendSignInSheet | null = null;
  /** Set while the sheet reads its machine, and when that read found nothing to sign in. */
  let reading = $state<{ problem: string | null; tryAgain: (() => void) | null } | null>(null);
  let readings = 0;

  export function open(next: SheetBackend, nextAction: SheetAction, nextChoices: SheetChoice[],
    tick?: ReadonlySet<string>): void {
    if (frame.isOpen()) return;
    show(next, nextAction);
    offer(nextChoices, tick);
  }

  /** Opens at once for a sign-in whose machine is not read yet, and says what the read finds. */
  export function openAfterReading(next: SheetBackend, read: (again: boolean) => Promise<SheetReading>): void {
    if (frame.isOpen()) return;
    show(next, "sign_in");
    void readFirst(read, false);
  }

  async function readFirst(read: (again: boolean) => Promise<SheetReading>, again: boolean): Promise<void> {
    const mine = ++readings;
    reading = { problem: null, tryAgain: null };
    const found = await read(again);
    // The sheet closed, or opened again, before the answer.
    if (mine !== readings) return;
    if ("choice" in found) offer([found.choice]);
    else reading = { problem: found.problem, tryAgain: found.canTryAgain ? () => void readFirst(read, true) : null };
  }

  function show(next: SheetBackend, nextAction: SheetAction): void {
    stop();
    backend = next;
    action = nextAction;
    progress = null;
    frame.open();
  }

  function offer(nextChoices: SheetChoice[], tick?: ReadonlySet<string>): void {
    reading = null;
    choices = nextChoices;
    ticked = Object.fromEntries(nextChoices.map(choice =>
      [choice.machineId, choice.available && (tick === undefined || tick.has(choice.machineId))]));
  }

  export function start(): void {
    run(choices.filter(choice => ticked[choice.machineId])
      .map(({ machineId, name, snapshot }) => ({ machineId, name, install: !snapshot.installed })));
  }
  /** The machines whose install failed. A person can try them again without the others. */
  const notInstalled = $derived(progress?.finished ? progress.steps.filter(step => step.installFailed) : []);

  function run(machines: SheetMachine[]): void {
    if (backend === null) return;
    sheet = new BackendSignInSheet(backend.key, backend.label, action, machines, ports, next => { progress = next; });
    progress = sheet.current();
    void sheet.run();
  }

  function stop(pageGone = false): void {
    approving = false;
    readings += 1;
    sheet?.leave(pageGone);
    sheet = null;
  }
  /** From the press on "Open sign-in page" until the person is back on this page. */
  let approving = false;
  function cameBack(): void { approving = false; }
  /** A page that can come back keeps its sign-in. So does one that goes away while the person
   *  approves: a browser can open the sign-in page in this tab, or drop this tab behind it. */
  function pageHides(event: PageTransitionEvent): void {
    if (!event.persisted && !approving) sheet?.pageCloses();
  }
  // An app update reloads the page and saves the writes it holds first. A cancel sent during the
  // reload itself is too late for that, so it goes to be saved as the update takes over the page.
  onDestroy(replacingScreens.subscribe(replacing => { if (replacing && !approving) sheet?.pageCloses(); }));
  // Back in the browser and a change of page remove the sheet without a press on Close.
  onDestroy(() => stop(true));

  function close(): void {
    stop();
    void frame.close();
  }

  const title = $derived(backend === null ? "" : action === "sign_in" ? `Sign in to ${backend.label}`
    : action === "sign_out" ? `Sign out of ${backend.label}` : `Sign in to ${backend.label} with another account`);
  const installs = $derived(action === "sign_in" && choices.some(choice => !choice.snapshot.installed));
  const anyTicked = $derived(choices.some(choice => ticked[choice.machineId]));

  const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);
  /** Only a proven sign-out ends the login at the provider. */
  const stillListed = $derived(backend?.providerCanListLogin ? " The provider can still list the login." : "");
  const beforeSignOut = $derived(`${stillListed}${backend?.signOutWarning ? ` ${backend.signOutWarning}` : ""}`);
  function stepLine(step: SheetStep): string {
    if (step.status === "done" && action === "sign_out") return `${step.detail}${stillListed}`;
    if (step.status === "queued") return "Waiting";
    if (step.status === "installing")
      return `Installing… ${step.progress ? `${megabytes(step.progress.installed_bytes)} of ${megabytes(step.progress.total_bytes)} MB on the disk.` : "This can take a few minutes."} You can close this. The install goes on, and you sign in later.`;
    if (step.status === "signing_out") return "Signing out…";
    if (step.status === "signing_in") return "Signing in";
    return step.detail ?? (step.status === "done" ? "Done." : "Did not finish.");
  }
</script>

<svelte:window onpagehide={pageHides} onfocus={cameBack} />
<svelte:document onvisibilitychange={() => { if (document.visibilityState === "visible") cameBack(); }} />

<SettingsSheet bind:this={frame} {title} onCancel={close} onClosed={stop} data-backend-sign-in-sheet>
  {#if reading !== null}
    {#if reading.problem === null}
      <p role="status">Checking the machine…</p>
    {:else}
      <p role="alert" data-backend-sign-in-problem>{reading.problem}</p>
    {/if}
    <div class="settings-actions">
      <Button variant="ghost" onclick={close}>{reading.problem === null ? "Cancel" : "Close"}</Button>
      {#if reading.tryAgain}<Button variant="primary" onclick={reading.tryAgain} data-backend-sign-in-try-again>Try again</Button>{/if}
    </div>
  {:else if progress === null}
    <p>
      {action === "sign_out" ? `Signs out on each ticked machine.${beforeSignOut}`
        : action === "switch" ? `Signs out, then signs in again on each ticked machine. Choose the new account on the sign-in page.${beforeSignOut}${backend?.canAddAccount ? " Old conversations of this login can stop working. To keep both logins, use Add account." : ""}`
        : choices.length === 1 ? `${installs ? `Installs ${backend?.label} and signs in` : "Signs in"} on ${choices[0]!.name}.`
        : `Each machine keeps its own login, so Regular Staff signs in on each ticked machine in turn.${installs ? ` Where ${backend?.label} is missing, it installs it first.` : ""}`}
    </p>
    <ul class="machines">
      {#each choices as choice (choice.machineId)}
        <li>
          <label class="sign-in-machine" class:dim={!choice.available}>
            <input type="checkbox" bind:checked={ticked[choice.machineId]} disabled={!choice.available}
              data-backend-sign-in-machine={choice.machineId} />
            <span>{choice.name}</span>
            {#if !choice.available}<small>away</small>
            {:else if !choice.snapshot.installed}<small>not installed</small>{/if}
          </label>
        </li>
      {/each}
    </ul>
    <div class="settings-actions">
      <Button variant="ghost" onclick={close}>Cancel</Button>
      <Button variant="primary" disabled={!anyTicked} onclick={start} data-backend-sign-in-sheet-start>Start</Button>
    </div>
  {:else}
    <ol class="steps">
      {#each progress.steps as step, index (step.machineId)}
        {@const choice = choices.find(item => item.machineId === step.machineId)}
        <li class="step" data-step-status={step.status} data-backend-sign-in-step={step.machineId}>
          <span class="step-name">{step.name}{progress.steps.length > 1 ? ` (${index + 1} of ${progress.steps.length})` : ""}</span>
          <span class="step-line" class:failed={step.status === "failed"}>{stepLine(step)}</span>
          {#if progress.current === index && choice}
            {#if signInIsPending(progress.signIn.signIn)}
              <BackendSignInBlock backendKey={choice.snapshot.backend_key} state={progress.signIn}
                onOpenPage={() => { approving = true; }} onCancel={() => sheet?.cancelSignIn()} onSubmit={text => sheet?.submit(text)} />
            {:else}
              <span class="step-line" role="status">Starting on {step.name}…</span>
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
    <div class="settings-actions">
      <Button variant={progress.finished && notInstalled.length === 0 ? "primary" : "secondary"} onclick={close} data-backend-sign-in-sheet-close>
        {progress.finished && notInstalled.length === 0 ? "Done" : "Close"}
      </Button>
      {#if notInstalled.length > 0}
        <Button variant="primary" onclick={() => run(notInstalled.map(({ machineId, name }) => ({ machineId, name, install: true })))}
          data-backend-install-again>Try again</Button>
      {/if}
    </div>
  {/if}
</SettingsSheet>

<style>
  .machines, .steps { list-style:none; margin:0; padding:0; display:grid; }
  .machines { margin:0 -10px; }
  .machines label { display:flex; align-items:center; gap:var(--space-3); min-height:36px; padding:var(--space-1) 10px; border-radius:var(--radius-md); font-size:var(--type-body); cursor:pointer; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .machines label:not(.dim):hover { background:var(--state-step); } }
  .machines label.dim { color:var(--tone-faint); cursor:default; }
  .machines small { margin-left:auto; font-size:var(--type-small); color:var(--tone-tertiary); }
  .machines input { appearance:none; flex:none; width:16px; height:16px; margin:0; border:1.5px solid var(--tone-tertiary); border-radius:var(--radius-sm); cursor:inherit; }
  .machines input:checked { border-color:transparent; background:var(--button-primary-fill); }
  .machines input:checked::after { content:""; display:block; width:8px; height:4px; margin:4px auto; border:solid var(--button-primary-ink); border-width:0 0 1.75px 1.75px; transform:rotate(-45deg); }
  .machines input:disabled { border-color:var(--tone-faint); }
  .steps { gap:var(--space-4); }
  .step { display:grid; gap:var(--space-1); }
  .step-name { font-size:var(--type-row); font-weight:500; color:var(--tone-strong); }
  .step-line { font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); }
  .step-line.failed { color:var(--accent-error); }
</style>
