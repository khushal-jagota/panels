<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "../Button.svelte";
  import BackendGuidedSignIn from "../conversation/BackendGuidedSignIn.svelte";
  import BackendSignInBlock from "../conversation/BackendSignInBlock.svelte";
  import BackendSignInSheet, { type SheetChoice } from "./BackendSignInSheet.svelte";
  import type { SheetAction, SheetPorts } from "../../lib/conversation/backendSignInSheet";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { backendStatus } from "../../lib/settings/statusText";
  import { withinScreenWait } from "../../lib/mutate";
  import { loadBackendPageSnapshots } from "../../lib/conversation/backendRefresh";
  import { backendCanBeSignedIn, backendNeedsGuidedSignIn, machineLoginLine } from "../../lib/conversation/backendSignIn";
  import { BackendSignInSession, type SignInPageState } from "../../lib/conversation/backendSignInSession";
  import { backendLabel } from "../../lib/drivers/presentation";
  import { cardFailureSentence } from "../../lib/conversation/backendCardLine";
  import { queries } from "../../lib/queryCatalogue";
  import {
    cancelBackendSignIn,
    readBackendSignIn,
    readBackends,
    signOutBackend,
    startBackendSignIn,
    submitBackendSignInReturnUrl,
    updateBackend,
    type BackendSnapshot,
    type BackendUpdateResult,
    type ConversationBackendKey
  } from "../../lib/conversation/wire";

  let { machineId, isHome, machineChoice }: { machineId: string; isHome: boolean; machineChoice: Snippet } = $props();
  const drivers = createQuery(() => queries.drivers());
  const machines = createQuery(() => queries.machines());
  /** The guided sign-in names the machine whose terminal the owner must use. */
  const machineName = $derived(machines.data?.machines.find(item => item.machine_id === machineId)?.name ?? "this machine");
  let snapshots = $state<BackendSnapshot[]>([]);
  /** Keep registry order. Additional cards belong only to the selected machine. */
  const backends = $derived.by(() => {
    const registered = drivers.data?.drivers ?? [];
    const rows = new Map(registered.map(driver => [driver.driver_kind, {
      key: driver.driver_kind, label: driver.label, checksForUpdates: driver.checks_for_updates
    }]));
    for (const snapshot of snapshots) {
      const key = snapshot.backend_key;
      if (!rows.has(key)) rows.set(key, { key, label: backendLabel(key, registered), checksForUpdates: !!snapshot.update_advisory });
    }
    return Array.from(rows.values());
  });
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let updating = $state<Partial<Record<ConversationBackendKey, boolean>>>({});
  let results = $state<Partial<Record<ConversationBackendKey, BackendUpdateResult>>>({});
  const anyUpdating = $derived(Object.values(updating).some(Boolean));
  const AT_REST: SignInPageState = { signIn: null, busy: false, error: null };
  /** One sign-in session per backend that can be signed in. */
  const signInSessions = new Map<ConversationBackendKey, BackendSignInSession>();
  let signInStates = $state<Partial<Record<ConversationBackendKey, SignInPageState>>>({});
  /** Every other machine's cards, for the line that says who each backend is signed in as there. */
  let otherSnapshots = $state<Record<string, BackendSnapshot[]>>({});
  let sheet: BackendSignInSheet;

  async function readOtherMachine(id: string): Promise<void> {
    try {
      otherSnapshots[id] = await readBackends(false, id);
    } catch {
      delete otherSnapshots[id];
    }
  }
  /** The machines in their list order, each with its cards. */
  const machineCards = $derived((machines.data?.machines ?? []).map(machine => ({
    machine,
    cards: machine.machine_id === machineId ? snapshots : otherSnapshots[machine.machine_id] ?? []
  })));
  $effect(() => {
    for (const machine of machines.data?.machines ?? [])
      if (machine.machine_id !== machineId && !(machine.machine_id in otherSnapshots)) void readOtherMachine(machine.machine_id);
  });

  const sheetPorts: SheetPorts = {
    machine: id => ({
      start: key => startBackendSignIn(key, id),
      read: key => readBackendSignIn(key, id),
      cancel: (key, sessionId) => cancelBackendSignIn(key, sessionId, id),
      submitReturnUrl: (key, sessionId, text) => submitBackendSignInReturnUrl(key, sessionId, text, id)
    }),
    signOut: (key, id) => signOutBackend(key, id),
    reloadCards: id => id === machineId ? refresh() : readOtherMachine(id),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
  };

  /** The machines a sheet can act on for this backend: those that run it and can do the action. */
  function sheetChoices(key: ConversationBackendKey, action: SheetAction): SheetChoice[] {
    return machineCards.flatMap(({ machine, cards }) => {
      const snapshot = cards.find(card => card.backend_key === key);
      if (!snapshot?.installed) return [];
      if (action !== "sign_out" && !backendCanBeSignedIn(snapshot)) return [];
      return [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }];
    });
  }
  function signsOut(key: ConversationBackendKey): boolean {
    return drivers.data?.drivers.find(driver => driver.driver_kind === key)?.signs_out === true;
  }
  function openSheet(backend: { key: ConversationBackendKey; label: string }, action: SheetAction): void {
    sheet.open(backend, action, sheetChoices(backend.key, action));
  }
  function loginLines(key: ConversationBackendKey): string[] {
    return machineCards.flatMap(({ machine, cards }) => {
      const line = machineLoginLine(cards.find(card => card.backend_key === key), machine.name, machine.available);
      return line === null ? [] : [line];
    });
  }

  async function refresh() {
    refreshing = true;
    refreshError = null;
    try {
      const result = await loadBackendPageSnapshots(value => { snapshots = value; },
        () => readBackends(false, machineId), () => readBackends(true, machineId));
      if (result.snapshots) snapshots = result.snapshots;
      refreshError = result.error;
    } finally {
      refreshing = false;
    }
  }

  async function update(key: ConversationBackendKey) {
    if (updating[key]) return;
    updating[key] = true;
    delete results[key];
    try {
      results[key] = await updateBackend(key, machineId);
    } catch (problem) {
      results[key] = {
        outcome: "failed",
        detail: problem instanceof Error ? problem.message : "The update request did not succeed.",
        output_tail: ""
      };
    } finally {
      // An unsuccessful command can still change the installation. The row offers Update
      // until the read shows the new version, so the control waits for that read for a
      // short, limited time. A second press would run the install again.
      await withinScreenWait(refresh());
      updating[key] = false;
    }
  }

  /** Entering finds a sign-in already in force on the server and resumes watching it. */
  function signInSession(key: ConversationBackendKey): BackendSignInSession {
    let session = signInSessions.get(key);
    if (session === undefined) {
      session = new BackendSignInSession({
        start: key => startBackendSignIn(key, machineId),
        read: key => readBackendSignIn(key, machineId),
        cancel: (key, sessionId) => cancelBackendSignIn(key, sessionId, machineId),
        submitReturnUrl: (key, sessionId, url) => submitBackendSignInReturnUrl(key, sessionId, url, machineId),
        reloadCards: () => refresh(),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
      }, next => { signInStates[key] = next; });
      signInSessions.set(key, session);
      void session.enter(key);
    }
    return session;
  }

  $effect(() => {
    for (const snapshot of snapshots) {
      if (backendCanBeSignedIn(snapshot)) signInSession(snapshot.backend_key);
    }
  });

  onMount(() => {
    void refresh();
    // Leaving stops watching without cancelling a sign-in on the server.
    return () => { for (const session of signInSessions.values()) session.leave(); };
  });

  /** The Update button shows whenever Panels can run the update, as before the redesign:
   *  an update that is already current can still repair a broken installation. */
  function offersUpdate(snapshot: BackendSnapshot | undefined): boolean {
    return isHome && Boolean(snapshot?.installed && snapshot.update_advisory?.update_command);
  }

  function failureLine(label: string, snapshot: BackendSnapshot | undefined): string {
    return snapshot?.version ? `The update did not finish. ${label} is still on ${snapshot.version}.` : "The update did not finish.";
  }
</script>

<SettingsPage title="Backends">
  {#snippet actions()}
    {@render machineChoice()}
    <Button variant="secondary" disabled={refreshing || anyUpdating} onclick={() => void refresh()}>
      {refreshing ? "Checking…" : isHome ? "Check for updates" : "Refresh"}
    </Button>
  {/snippet}
  {#if refreshError}<p class="backend-refresh-error" role="alert">Could not refresh backend versions. {refreshError}</p>{/if}
  {#if drivers.isPending && backends.length === 0}
    <span class="skeleton-status" role="status">Loading backends…</span>
    <div class="backend-skeleton" aria-hidden="true">
      <SettingsSection first>
        {#each Array.from({ length: 3 }, (_, index) => index) as index}
          <div class="backend-skeleton-row">
            <span class="skeleton-line" style:width={`${20 + ((index * 17) % 25)}%`}></span>
            <span class="skeleton-line backend-skeleton-description" style:width={`${40 + ((index * 23) % 30)}%`}></span>
          </div>
        {/each}
      </SettingsSection>
    </div>
  {:else}
    <SettingsSection first>
      {#each backends as backend (backend.key)}
        {@const snapshot = snapshots.find(item => item.backend_key === backend.key)}
        {@const result = results[backend.key]}
        {@const signInState = signInStates[backend.key] ?? AT_REST}
        {@const failed = result?.outcome === "failed" && !updating[backend.key]}
        <SettingsRow label={backend.label} description={backendStatus(snapshot, { refreshing, refreshError, checksForUpdates: backend.checksForUpdates })} rowId={`backends:${backend.key}`}
          error={failed ? failureLine(backend.label, snapshot) : null}>
          {#snippet control()}
            <div class="backend-controls" data-backend={backend.key} aria-busy={!!updating[backend.key]}>
              {#if offersUpdate(snapshot) || updating[backend.key]}
                <Button disabled={!!updating[backend.key] || refreshing} onclick={() => void update(backend.key)} aria-label={`Update ${backend.label}`}>
                  {updating[backend.key] ? "Updating…" : "Update"}
                </Button>
              {/if}
              {#if sheetChoices(backend.key, "sign_in").length > 0}
                <Button variant={snapshot?.identity?.status === "unauthenticated" ? "primary" : "secondary"}
                  onclick={() => openSheet(backend, "sign_in")} data-backend-sign-in-start={backend.key}>Sign in</Button>
                {#if signsOut(backend.key)}
                  <Button onclick={() => openSheet(backend, "sign_out")} data-backend-sign-out={backend.key}>Sign out</Button>
                  <Button onclick={() => openSheet(backend, "switch")} data-backend-switch-account={backend.key}>Sign in with another account</Button>
                {/if}
              {/if}
            </div>
          {/snippet}
          {#snippet after()}
            {@const logins = loginLines(backend.key)}
            {#if logins.length > 0}
              <p class="backend-logins" data-backend-logins={backend.key}>{logins.join(" · ")}</p>
            {/if}
            {#if snapshot?.refresh_failure && !refreshing}
              <p class="backend-card-failure" role="status" data-backend-card-failure={backend.key}>{cardFailureSentence(backend.label, machineName, snapshot.read_at)}</p>
            {/if}
            {#if result && !updating[backend.key]}
              <div class="backend-after">
                <p class="backend-result" role={result.outcome === "failed" ? "alert" : "status"}>{result.detail}</p>
                {#if result.outcome === "failed" && result.output_tail}
                  <details class="backend-output"><summary>Update output</summary><pre class="backend-codebox">{result.output_tail}</pre></details>
                {/if}
              </div>
            {/if}
            {#if snapshot && backendNeedsGuidedSignIn(snapshot)}
              <BackendGuidedSignIn label={backend.label} {machineName} command={snapshot.identity?.login_command ?? ""}
                checking={refreshing} onCheck={() => void refresh()} />
            {/if}
            {#if snapshot}
              <BackendSignInBlock label={backend.label} {snapshot} state={signInState} offerStart={false}
                onStart={() => void signInSession(backend.key).start(backend.key)}
                onCancel={() => void signInSession(backend.key).cancel(backend.key)}
                onSubmit={returnUrl => void signInSession(backend.key).submitReturnUrl(backend.key, returnUrl)} />
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  {/if}
</SettingsPage>
<BackendSignInSheet bind:this={sheet} ports={sheetPorts} />

<style>
  .backend-refresh-error { margin:var(--page-block-gap) 0 0; font-size:var(--type-small); color:var(--accent-error); }
  .backend-controls { display:flex; align-items:center; gap:var(--space-2); flex:none; }
  .backend-logins { margin:0 0 var(--space-3); font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .backend-card-failure { margin:0 0 var(--space-3); font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .backend-after { display:grid; gap:var(--space-2); padding:0 0 var(--space-4); }
  .backend-result { margin:0; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .backend-output summary { width:max-content; cursor:pointer; font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .backend-output summary:hover { color:var(--tone-secondary); }
  .backend-codebox { margin:var(--space-2) 0 0; padding:var(--space-3); background:var(--surface-recessed); border-radius:var(--radius-md); font:var(--type-code)/1.6 var(--font-mono); color:var(--tone-primary); white-space:pre-wrap; overflow-wrap:anywhere; }
  .backend-skeleton { animation:backend-skeleton-in var(--skeleton-fade) var(--timing-ease) var(--skeleton-delay) both; }
  .backend-skeleton-row { display:flex; flex-direction:column; justify-content:center; min-height:52px; }
  .backend-skeleton-description { height:8px; margin-top:var(--space-2); }
  @keyframes backend-skeleton-in { from { opacity:0; } to { opacity:1; } }
  @media (prefers-reduced-motion: reduce) { .backend-skeleton { animation:none; } }
</style>
