<script module lang="ts">
  import type { BackendSnapshot } from "../../lib/conversation/wire";
  /** One machine the sheet can act on. An away machine is listed but not ticked. */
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
  import { openDialog, closeDialog, POP_AWAY } from "../../lib/motion/presence";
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
  import type { ConversationBackendKey } from "../../lib/conversation/wire";

  let { ports }: { ports: SheetPorts } = $props();
  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let backend = $state<{ key: ConversationBackendKey; label: string } | null>(null);
  let action = $state<SheetAction>("sign_in");
  let choices = $state<SheetChoice[]>([]);
  let ticked = $state<Record<string, boolean>>({});
  let progress = $state<SheetState | null>(null);
  let sheet: BackendSignInSheet | null = null;
  /** Set while the sheet reads its machine, and when that read found nothing to sign in. */
  let reading = $state<{ problem: string | null; tryAgain: (() => void) | null } | null>(null);
  let readings = 0;

  /** `tick` names the machines ticked at first. Without it, every available machine is. */
  export function open(next: { key: ConversationBackendKey; label: string }, nextAction: SheetAction, nextChoices: SheetChoice[],
    tick?: ReadonlySet<string>): void {
    if (dialog.open) return;
    show(next, nextAction);
    offer(nextChoices, tick);
  }

  /** Opens at once for a sign-in whose machine is not read yet, and says what the read finds. */
  export function openAfterReading(next: { key: ConversationBackendKey; label: string }, read: (again: boolean) => Promise<SheetReading>): void {
    if (dialog.open) return;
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

  function show(next: { key: ConversationBackendKey; label: string }, nextAction: SheetAction): void {
    stop();
    backend = next;
    action = nextAction;
    progress = null;
    openDialog(dialog, { away: POP_AWAY });
  }

  function offer(nextChoices: SheetChoice[], tick?: ReadonlySet<string>): void {
    reading = null;
    choices = nextChoices;
    ticked = Object.fromEntries(nextChoices.map(choice =>
      [choice.machineId, choice.available && (tick === undefined || tick.has(choice.machineId))]));
  }

  function start(): void {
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
    void closeDialog(dialog, { away: POP_AWAY });
  }

  const title = $derived(backend === null ? "" : action === "sign_in" ? `Sign in to ${backend.label}`
    : action === "sign_out" ? `Sign out of ${backend.label}` : `Sign in to ${backend.label} with another account`);
  const installs = $derived(action === "sign_in" && choices.some(choice => !choice.snapshot.installed));
  const anyTicked = $derived(choices.some(choice => ticked[choice.machineId]));

  function stepLine(step: SheetStep): string {
    if (step.status === "queued") return "Waiting";
    if (step.status === "installing")
      return "Installing… This can take a few minutes. You can close this. The install goes on, and you sign in later.";
    if (step.status === "signing_out") return "Signing out…";
    if (step.status === "signing_in") return "Signing in";
    return step.detail ?? (step.status === "done" ? "Done." : "Did not finish.");
  }
</script>

<svelte:window onpagehide={pageHides} onfocus={cameBack} />
<svelte:document onvisibilitychange={() => { if (document.visibilityState === "visible") cameBack(); }} />

<dialog bind:this={dialog} aria-labelledby={heading} oncancel={event => { event.preventDefault(); close(); }}
  onclose={event => { if (!event.currentTarget.open) stop(); }} data-backend-sign-in-sheet>
  <h2 id={heading}>{title}</h2>
  {#if reading !== null}
    {#if reading.problem === null}
      <p role="status">Checking the machine…</p>
    {:else}
      <p role="alert" data-backend-sign-in-problem>{reading.problem}</p>
    {/if}
    <footer>
      <Button onclick={close}>{reading.problem === null ? "Cancel" : "Close"}</Button>
      {#if reading.tryAgain}<Button variant="primary" onclick={reading.tryAgain} data-backend-sign-in-try-again>Try again</Button>{/if}
    </footer>
  {:else if progress === null}
    <p>
      {action === "sign_out" ? "Signs out on each ticked machine."
        : action === "switch" ? "Signs out, then signs in again on each ticked machine. Choose the new account on the sign-in page."
        : choices.length === 1 ? `${installs ? `Installs ${backend?.label} and signs in` : "Signs in"} on ${choices[0]!.name}.`
        : `Each machine keeps its own login, so Regular Staff signs in on each ticked machine in turn.${installs ? ` Where ${backend?.label} is missing, it installs it first.` : ""}`}
    </p>
    <ul class="machines">
      {#each choices as choice (choice.machineId)}
        <li>
          <label>
            <input type="checkbox" bind:checked={ticked[choice.machineId]} disabled={!choice.available}
              data-backend-sign-in-machine={choice.machineId} />
            <span>{choice.name}</span>
            {#if !choice.available}<span class="note">away</span>
            {:else if !choice.snapshot.installed}<span class="note">not installed</span>{/if}
          </label>
        </li>
      {/each}
    </ul>
    <footer>
      <Button onclick={close}>Cancel</Button>
      <Button variant="primary" disabled={!anyTicked} onclick={start} data-backend-sign-in-sheet-start>Start</Button>
    </footer>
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
    <footer>
      <Button variant={progress.finished && notInstalled.length === 0 ? "primary" : "secondary"} onclick={close} data-backend-sign-in-sheet-close>
        {progress.finished && notInstalled.length === 0 ? "Done" : "Close"}
      </Button>
      {#if notInstalled.length > 0}
        <Button variant="primary" onclick={() => run(notInstalled.map(({ machineId, name }) => ({ machineId, name, install: true })))}
          data-backend-install-again>Try again</Button>
      {/if}
    </footer>
  {/if}
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; overflow-wrap:anywhere; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .machines, .steps { list-style:none; margin:var(--space-3) 0 0; padding:0; display:grid; gap:var(--space-2); }
  .machines label { display:flex; align-items:center; gap:var(--space-2); cursor:pointer; }
  .machines input { accent-color:var(--tone-strong); width:16px; height:16px; margin:0; }
  .note { font-size:var(--type-small); color:var(--tone-tertiary); }
  .step { display:grid; gap:var(--space-1); padding:var(--space-2) 0; border-top:var(--border-hairline) solid var(--border-color); }
  .step:first-child { border-top:none; }
  .step-name { font-weight:var(--weight-title); color:var(--tone-strong); }
  .step-line { font-size:var(--type-small); color:var(--tone-tertiary); }
  .step-line.failed { color:var(--accent-error); }
  footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
</style>
