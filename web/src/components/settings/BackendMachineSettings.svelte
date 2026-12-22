<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { copyToClipboard } from "../../lib/clipboard";
  import Button from "../Button.svelte";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import BackendSignInSheet, { type SheetChoice } from "./BackendSignInSheet.svelte";
  import type { SheetAction, SheetPorts } from "../../lib/conversation/backendSignInSheet";
  import LinkedText from "../LinkedText.svelte";
  import { shownReadError } from "../../lib/connectionSign";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsReadFailure from "./SettingsReadFailure.svelte";
  import PageActionsMenu from "../pageHeader/PageActionsMenu.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { backendStatus } from "../../lib/settings/statusText";
  import { withinScreenWait } from "../../lib/mutate";
  import { loadBackendPageSnapshots } from "../../lib/conversation/backendRefresh";
  import { backendCanBeInstalled, backendCanBeSignedIn, loginSummary, rowSignInActions } from "../../lib/conversation/backendSignIn";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { backendLabel, driverFor } from "../../lib/drivers/presentation";
  import { cardFailureSentence } from "../../lib/conversation/backendCardLine";
  import { queries } from "../../lib/queryCatalogue";
  import {
    readBackends,
    updateBackend,
    queuedBackendUpdate,
    ConversationWireError,
    type BackendSnapshot,
    type BackendUpdateResult,
    type ConversationBackendKey
  } from "../../lib/conversation/wire";

  let { machineId, machineChoice }: { machineId: string; machineChoice: Snippet } = $props();
  const drivers = createQuery(() => queries.drivers());
  const machines = createQuery(() => queries.machines());
  const machine = $derived(machines.data?.machines.find(item => item.machine_id === machineId));
  const machineName = $derived(machine?.name ?? "this machine");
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
  const hasBackends = $derived(drivers.data !== undefined || backends.length > 0);
  const driversFailed = $derived(shownReadError(drivers.error, hasBackends) !== null);
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let updating = $state<Partial<Record<ConversationBackendKey, boolean>>>({});
  let results = $state<Partial<Record<ConversationBackendKey, BackendUpdateResult>>>({});
  const anyUpdating = $derived(Object.values(updating).some(Boolean));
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

  /* Sign-in covers every machine at once and never depends on the machine chosen above, which
   * scopes only this page's versions and updates. */
  const sheetPorts: SheetPorts = createSheetPorts(id => id === machineId ? refresh() : readOtherMachine(id));

  /** The machines a sheet can act on for this backend: those that run it and can do the action. */
  function sheetChoices(key: ConversationBackendKey, action: SheetAction): SheetChoice[] {
    return machineCards.flatMap(({ machine, cards }) => {
      const snapshot = cards.find(card => card.backend_key === key);
      if (snapshot === undefined) return [];
      if (!snapshot.installed && !(action === "sign_in" && backendCanBeInstalled(snapshot))) return [];
      if (snapshot.installed && action !== "sign_out" && !backendCanBeSignedIn(snapshot)) return [];
      return [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }];
    });
  }
  function signsOut(key: ConversationBackendKey): boolean {
    return drivers.data?.drivers.find(driver => driver.driver_kind === key)?.signs_out === true;
  }
  function openSheet(backend: { key: ConversationBackendKey; label: string }, action: SheetAction, tick?: ReadonlySet<string>): void {
    // A new try starts here. What the last one said is over.
    if (results[backend.key]?.outcome === "failed") delete results[backend.key];
    sheet.open(backend, action, sheetChoices(backend.key, action), tick);
  }
  function loginLine(key: ConversationBackendKey): string | null {
    return loginSummary(machineCards.map(({ machine, cards }) => ({
      name: machine.name, available: machine.available, snapshot: cards.find(card => card.backend_key === key)
    })));
  }
  const MENU_LABELS = { switch: "Sign in with another account", sign_out: "Sign out", sign_in_again: "Sign in again", sign_in_elsewhere: "Sign in on another machine" } as const;
  /** The row's sign-in actions: Sign in where it is needed, and a quiet menu for the rest. */
  function rowActions(backend: { key: ConversationBackendKey; label: string }): { signIn: Set<string>; nowhere: boolean; menu: PageMenuEntry[] } {
    const actions = rowSignInActions(sheetChoices(backend.key, "sign_in"), signsOut(backend.key));
    const nowhere = actions.signIn.size > 0 && actions.signIn === actions.missing;
    return {
      // An agent that no machine has goes on the machine chosen above. The others stay one tick away.
      signIn: nowhere && actions.signIn.has(machineId) ? new Set([machineId]) : actions.signIn,
      nowhere,
      menu: actions.menu.map(item => ({
        id: item, label: MENU_LABELS[item],
        run: () => item === "sign_in_again" ? openSheet(backend, "sign_in", actions.signedIn)
          : item === "sign_in_elsewhere" ? openSheet(backend, "sign_in", actions.missing) : openSheet(backend, item)
      }))
    };
  }
  /** When some row has a "…" menu, rows without one keep its place, so the Sign in buttons line up. */
  const anyRowMenu = $derived(backends.some(backend => rowActions(backend).menu.length > 0));

  /** A plain read does not ask the machine why an install failed. Until one does, the row keeps
   *  what it knows, so it does not change back and forth. */
  function withKnownFailures(cards: BackendSnapshot[]): BackendSnapshot[] {
    const known = new Map(snapshots.map(card => [card.backend_key, card.install_failure]));
    return cards.map(card => card.installed || card.install_failure !== undefined
      ? card : { ...card, install_failure: known.get(card.backend_key) });
  }
  function show(cards: BackendSnapshot[]): void {
    const missing = new Set(snapshots.filter(card => !card.installed).map(card => card.backend_key));
    // The agent is there now, so what the row said about its install is over.
    for (const card of cards)
      if (card.installed && missing.has(card.backend_key) && results[card.backend_key]?.outcome === "failed")
        delete results[card.backend_key];
    snapshots = withKnownFailures(cards);
  }

  async function refresh() {
    refreshing = true;
    refreshError = null;
    try {
      const result = await loadBackendPageSnapshots(show,
        () => readBackends(false, machineId), () => readBackends(true, machineId));
      if (result.snapshots) {
        show(result.snapshots);
        for (const card of snapshots) {
          if (card.pending_update?.outcome === "queued" && !updating[card.backend_key])
            follow(card.backend_key, card.pending_update);
        }
      }
      refreshError = result.error;
    } finally {
      refreshing = false;
    }
  }

  // The machine owns the queue. An open page reads the count for active jobs only.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  let queueErrors = $state<Record<string, string>>({});
  function follow(key: string, result: BackendUpdateResult) {
    if (closed) return;
    results[key] = result;
    updating[key] = true;
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => void checkQueue(key), 5000));
  }
  async function finish(key: string, result: BackendUpdateResult) {
    if (closed) return;
    clearTimeout(timers.get(key));
    timers.delete(key);
    delete queueErrors[key];
    results[key] = result;
    // A failed command can still change the installation.
    if (result.outcome !== "cancelled") await withinScreenWait(refresh());
    updating[key] = false;
  }
  async function checkQueue(key: string, cancel = false) {
    const current = results[key];
    if (!current?.update_id || current.outcome !== "queued") return;
    clearTimeout(timers.get(key));
    try {
      const result = await queuedBackendUpdate(key, machineId, current.update_id, cancel);
      if (results[key] !== current) return;
      delete queueErrors[key];
      if (result.outcome === "queued") follow(key, result);
      else await finish(key, result);
    } catch (problem) {
      if (results[key] !== current) return;
      if (!cancel && problem instanceof ConversationWireError && problem.status === 409) {
        await finish(key, { outcome: "failed", detail: problem.message, output_tail: "" });
        return;
      }
      queueErrors[key] = cancel ? "Could not confirm cancellation. Checking again…" : "Could not read the queue. Checking again…";
      follow(key, current);
    }
  }
  async function update(key: ConversationBackendKey) {
    if (updating[key]) return;
    updating[key] = true;
    delete results[key];
    try {
      const result = await updateBackend(key, machineId);
      if (result.outcome === "queued") follow(key, result);
      else await finish(key, result);
    } catch (problem) {
      await finish(key, {
        outcome: "failed",
        detail: problem instanceof Error ? problem.message : "The update request did not succeed.",
        output_tail: ""
      });
    }
  }

  let copiedCommand = $state<string | null>(null);
  async function copyCommand(command: string): Promise<void> {
    if (!await copyToClipboard(command)) return;
    copiedCommand = command;
    setTimeout(() => (copiedCommand = null), COPIED_MARK_MS);
  }

  onMount(() => {
    void refresh();
    return () => {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
    };
  });

  function offersUpdate(snapshot: BackendSnapshot | undefined): boolean {
    return Boolean(snapshot?.installed && snapshot.update_advisory?.update_available && snapshot.update_advisory.update_command);
  }
</script>

<SettingsPage title="Backends">
  {#snippet actions()}
    {@render machineChoice()}
    <Button variant="secondary" disabled={refreshing || anyUpdating} onclick={() => void refresh()}>
      {refreshing ? "Checking…" : "Check for updates"}
    </Button>
  {/snippet}
  <!-- One row at a time: while the list's own row shows a failure, its Retry also checks the versions. -->
  {#if refreshError && !driversFailed}
    <div class="backend-refresh-error"><SettingsSection first>
      <SettingsReadFailure title="Could not refresh backend versions." error={{ message: refreshError }} disabled={refreshing} onRetry={() => void refresh()} />
    </SettingsSection></div>
  {/if}
  <SettingsRead error={drivers.error} hasData={hasBackends} onRetry={() => Promise.all([drivers.refetch(), refreshError ? refresh() : null])} loadingText="Loading backends…" rows={5}>
    <SettingsSection first>
      {#each backends as backend (backend.key)}
        {@const snapshot = snapshots.find(item => item.backend_key === backend.key)}
        <!-- The machine's own reason is the newest one about an install. What this page saw is older. -->
        {@const machineSaysWhy = snapshot?.installed === false && !!snapshot.install_failure}
        {@const result = updating[backend.key] || machineSaysWhy ? undefined : results[backend.key]}
        {@const failed = result?.outcome === "failed"}
        {@const pending = results[backend.key]?.outcome === "queued" ? results[backend.key] : undefined}
        {@const { signIn: needs, nowhere, menu } = rowActions(backend)}
        {@const icon = driverFor(backend.key, drivers.data?.drivers)?.icon}
        <SettingsRow label={backend.label} rowId={`backends:${backend.key}`}
          error={failed ? `${backend.label} ${snapshot?.installed === false ? "install" : "update"} failed on ${machineName}. ${result.detail}` : null}>
          {#snippet lead()}{#if icon}<img class="backend-mark" src={icon.url} alt="" data-mono-mark={icon.monochrome || undefined} />{/if}{/snippet}
          {#snippet description()}
            {@const logins = loginLine(backend.key)}
            <div><LinkedText text={backendStatus(snapshot, { refreshing, refreshError, checksForUpdates: backend.checksForUpdates })} standalone /></div>
            {#if snapshot?.installed === false && !updating[backend.key]}
              {@const note = snapshot.install_note ?? (backendCanBeInstalled(snapshot) ? null : snapshot.diagnoses[0])}
              {#if snapshot.install_failure}<div data-backend-install-failure={backend.key}>The last install failed. {snapshot.install_failure}</div>{/if}
              {#if note}
                {@const parts = note.split("`")}
                <div class="backend-note" data-backend-manual-install={backend.key}>
                  {#each parts as part, index}{#if index % 2 === 0}{part}{:else}<code>{part}</code>{/if}{/each}
                  {#each parts.filter((part, index) => index % 2 === 1 && part.includes(" ")) as command}
                    <Button variant="ghost" onclick={() => void copyCommand(command)} aria-label={`Copy the install command of ${backend.label}`}>
                      {copiedCommand === command ? "Copied" : "Copy"}
                    </Button>
                  {/each}
                </div>
              {/if}
            {/if}
            {#if logins}<div data-backend-logins={backend.key}>{logins}</div>{/if}
            {#if snapshot?.refresh_failure && !refreshing}
              <div role="status" data-backend-card-failure={backend.key}>{cardFailureSentence(backend.label, machineName, snapshot.read_at)}</div>
            {/if}
            {#if pending?.workers}
              <div role="status">{pending.detail}. New starts wait. Cancel to let them start without the update.</div>
            {:else if result && !failed}<div role="status">{result.detail}</div>{/if}
          {/snippet}
          {#snippet actions()}
            {#if pending?.workers}
              <Button variant="secondary" disabled={!machine?.available} onclick={() => void checkQueue(backend.key, true)}
                aria-label={`Cancel ${backend.label} update on ${machineName}`}>Cancel update</Button>
            {:else if offersUpdate(snapshot) || updating[backend.key]}
              <Button disabled={!machine?.available || !!updating[backend.key] || refreshing} aria-busy={!!updating[backend.key]} onclick={() => void update(backend.key)} aria-label={`Update ${backend.label} on ${machineName}`}>
                {!updating[backend.key] ? "Update" : snapshot?.installed === false ? "Installing…" : "Updating…"}
              </Button>
            {/if}
            {#if needs.size > 0 && !(nowhere && updating[backend.key])}
              <Button variant={nowhere ? "secondary" : "primary"} onclick={() => openSheet(backend, "sign_in", needs)} data-backend-sign-in-start={backend.key}>{nowhere && snapshot?.install_failure ? "Try again" : "Sign in"}</Button>
            {/if}
          {/snippet}
          {#snippet control()}
            {#if menu.length > 0}<PageActionsMenu label={`${backend.label} sign-in`} groups={[menu]} />
            {:else if anyRowMenu}<span class="settings-menu-slot" aria-hidden="true"></span>{/if}
          {/snippet}
          {#snippet after()}
            {#if queueErrors[backend.key]}<p class="settings-note" role="alert">{queueErrors[backend.key]}</p>{/if}
            {#if failed && result.output_tail}
              <details class="backend-output"><summary>Update output</summary><pre class="settings-code backend-codebox">{result.output_tail}</pre></details>
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  </SettingsRead>
</SettingsPage>
<BackendSignInSheet bind:this={sheet} ports={sheetPorts} />

<style>
  .backend-refresh-error { margin-bottom:var(--page-block-gap); }
  .backend-mark { display:block; width:18px; height:18px; }
  .backend-note code { font-family:var(--font-mono); overflow-wrap:anywhere; color:var(--tone-secondary); }
  .settings-menu-slot { width:var(--button-height); }
  @media (pointer: coarse) { .settings-menu-slot { width:40px; } }
  .backend-output summary { width:max-content; cursor:pointer; font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .backend-output summary:hover { color:var(--tone-secondary); }
  .backend-codebox { margin-top:var(--space-2); padding-right:var(--space-3); }
</style>
