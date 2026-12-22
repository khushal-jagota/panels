<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import Button from "../Button.svelte";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import BackendSignInSheet, { type SheetChoice } from "./BackendSignInSheet.svelte";
  import type { SheetAction, SheetPorts } from "../../lib/conversation/backendSignInSheet";
  import SettingsPage from "./SettingsPage.svelte";
  import PageActionsMenu from "../pageHeader/PageActionsMenu.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { backendStatus } from "../../lib/settings/statusText";
  import { withinScreenWait } from "../../lib/mutate";
  import { loadBackendPageSnapshots } from "../../lib/conversation/backendRefresh";
  import { backendCanBeInstalled, backendCanBeSignedIn, loginSummary, rowSignInActions } from "../../lib/conversation/backendSignIn";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { backendLabel } from "../../lib/drivers/presentation";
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
    await navigator.clipboard.writeText(command).then(() => {
      copiedCommand = command;
      setTimeout(() => (copiedCommand = null), COPIED_MARK_MS);
    }, () => {});
  }

  onMount(() => {
    void refresh();
    return () => {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
    };
  });

  /** The Update button shows whenever Panels can run the update, as before the redesign:
   *  an update that is already current can still repair a broken installation. */
  function offersUpdate(snapshot: BackendSnapshot | undefined): boolean {
    return Boolean(snapshot?.installed && snapshot.update_advisory?.update_command);
  }
</script>

<SettingsPage title="Backends">
  {#snippet actions()}
    {@render machineChoice()}
    <Button variant="secondary" disabled={refreshing || anyUpdating} onclick={() => void refresh()}>
      {refreshing ? "Checking…" : "Check for updates"}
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
        <!-- The machine's own reason is the newest one about an install. What this page saw is older. -->
        {@const machineSaysWhy = snapshot?.installed === false && !!snapshot.install_failure}
        {@const result = updating[backend.key] || machineSaysWhy ? undefined : results[backend.key]}
        {@const failed = result?.outcome === "failed"}
        {@const pending = results[backend.key]?.outcome === "queued" ? results[backend.key] : undefined}
        <SettingsRow label={backend.label} description={backendStatus(snapshot, { refreshing, refreshError, checksForUpdates: backend.checksForUpdates })} rowId={`backends:${backend.key}`}
          error={failed ? `${backend.label} ${snapshot?.installed === false ? "install" : "update"} failed on ${machineName}. ${result.detail}` : null}>
          {#snippet control()}
            {@const { signIn: needs, nowhere, menu } = rowActions(backend)}
            <div class="backend-controls" data-backend={backend.key} aria-busy={!!updating[backend.key]}>
              {#if pending?.workers}
                <Button variant="secondary" disabled={!machine?.available} onclick={() => void checkQueue(backend.key, true)}
                  aria-label={`Cancel ${backend.label} update on ${machineName}`}>Cancel update</Button>
              {:else if offersUpdate(snapshot) || updating[backend.key]}
                <Button disabled={!machine?.available || !!updating[backend.key] || refreshing} onclick={() => void update(backend.key)} aria-label={`Update ${backend.label} on ${machineName}`}>
                  {!updating[backend.key] ? "Update" : snapshot?.installed === false ? "Installing…" : "Updating…"}
                </Button>
              {/if}
              {#if needs.size > 0 && !(nowhere && updating[backend.key])}
                <Button variant={nowhere ? "secondary" : "primary"} onclick={() => openSheet(backend, "sign_in", needs)} data-backend-sign-in-start={backend.key}>{nowhere && snapshot?.install_failure ? "Try again" : "Sign in"}</Button>
              {/if}
              {#if menu.length > 0}
                <span data-backend-sign-in-menu={backend.key}><PageActionsMenu label={`${backend.label} sign-in`} groups={[menu]} /></span>
              {:else if anyRowMenu && needs.size > 0}
                <span class="backend-menu-slot" aria-hidden="true"></span>
              {/if}
            </div>
          {/snippet}
          {#snippet after()}
            {@const logins = loginLine(backend.key)}
            {#if snapshot?.installed === false && !updating[backend.key]}
              {@const note = snapshot.install_note ?? (backendCanBeInstalled(snapshot) ? null : snapshot.diagnoses[0])}
              {#if snapshot.install_failure}
                <p class="backend-logins" data-backend-install-failure={backend.key}>The last install failed. {snapshot.install_failure}</p>
              {/if}
              {#if note}
                {@const parts = note.split("`")}
                <p class="backend-logins" data-backend-manual-install={backend.key}>
                  {#each parts as part, index}{#if index % 2 === 0}{part}{:else}<code>{part}</code>{/if}{/each}
                  {#each parts.filter((part, index) => index % 2 === 1 && part.includes(" ")) as command}
                    <Button variant="ghost" onclick={() => void copyCommand(command)} aria-label={`Copy the install command of ${backend.label}`}>
                      {copiedCommand === command ? "Copied" : "Copy"}
                    </Button>
                  {/each}
                </p>
              {/if}
            {/if}
            {#if logins}
              <p class="backend-logins" data-backend-logins={backend.key}>{logins}</p>
            {/if}
            {#if snapshot?.refresh_failure && !refreshing}
              <p class="backend-card-failure" role="status" data-backend-card-failure={backend.key}>{cardFailureSentence(backend.label, machineName, snapshot.read_at)}</p>
            {/if}
            {#if pending?.workers}
              <p class="backend-after backend-result" role="status">{pending.detail}. New starts wait. Cancel to let them start without the update.</p>
            {/if}
            {#if queueErrors[backend.key]}<p role="alert">{queueErrors[backend.key]}</p>{/if}
            {#if failed && result.output_tail}
              <details class="backend-after backend-output"><summary>Update output</summary><pre class="backend-codebox">{result.output_tail}</pre></details>
            {:else if result && !failed}
              <p class="backend-after backend-result" role="status">{result.detail}</p>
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
  .backend-menu-slot { width:var(--button-height); flex:none; }
  @media (pointer: coarse) { .backend-menu-slot { width:40px; } }
  .backend-logins { margin:0 0 var(--space-3); font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .backend-card-failure { margin:0 0 var(--space-3); font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .backend-logins code { font-family:var(--font-mono); overflow-wrap:anywhere; color:var(--tone-secondary); }
  .backend-after { padding:0 0 var(--space-4); }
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
