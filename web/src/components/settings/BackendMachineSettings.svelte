<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount, untrack } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { copyToClipboard } from "../../lib/clipboard";
  import Button from "../Button.svelte";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import AddAccountSheet from "./AddAccountSheet.svelte";
  import RemoveAccountSheet from "./RemoveAccountSheet.svelte";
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
  import { loadBackendPageSnapshots } from "../../lib/conversation/backendRefresh";
  import { backendCanBeInstalled, backendCanBeSignedIn, loginSummary, rowSignInActions, usesMachineKey } from "../../lib/conversation/backendSignIn";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { backendLabel, driverFor } from "../../lib/drivers/presentation";
  import { cardFailureSentence, readWarning } from "../../lib/conversation/backendCardLine";
  import { queries } from "../../lib/queryCatalogue";
  import { accountCards, leftText, type AccountCard } from "../../lib/conversation/accountCards";
  import { accountEmail, closeRemovalNotice, makeDefaultAccount, renameAccount, sameName, SAME_NAME, type AgentAccount } from "../../lib/agentAccounts";
  import { addAccountIsShown } from "../../lib/settings/addAccountIsShown";
  import { errorMessage } from "../../lib/ui";
  import { mutateJson, withinScreenWait } from "../../lib/mutate";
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
  const accounts = createQuery(() => queries.agentAccounts());
  /** One row for each account. A program with one account has no name on its row. */
  type Row = { id: string; key: ConversationBackendKey; label: string; checksForUpdates: boolean; account: AgentAccount | null; first: boolean };
  const accountsOf = (key: string) => accounts.data?.accounts.filter(account => account.program === key) ?? [];
  const rows = $derived(backends.flatMap((backend): Row[] => {
    const own = accountsOf(backend.key);
    return own.length > 1
      ? own.map(account => ({ ...backend, id: account.account_id, account, first: account.account_id === backend.key }))
      : [{ ...backend, id: backend.key, account: null, first: true }];
  }));
  const cardOf = (cards: readonly BackendSnapshot[], row: Row): AccountCard | undefined =>
    accountCards(cards).find(card => card.backend_key === row.key && card.account_id === row.id);
  const offersAdd = (row: Row) => row.first && addAccountIsShown(driverFor(row.key, drivers.data?.drivers));
  const hasBackends = $derived(drivers.data !== undefined || backends.length > 0);
  const driversFailed = $derived(shownReadError(drivers.error, hasBackends) !== null);
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let updating = $state<Partial<Record<ConversationBackendKey, boolean>>>({});
  let results = $state<Partial<Record<ConversationBackendKey, BackendUpdateResult>>>({});
  const anyUpdating = $derived(Object.values(updating).some(Boolean));
  let otherSnapshots = $state<Record<string, BackendSnapshot[]>>({});
  let sheet: BackendSignInSheet;
  let addSheet: AddAccountSheet;
  let removeSheet: RemoveAccountSheet;
  /** The account that the sign-in sheet works on. The first one is the login of the machine itself. */
  let sheetAccount = $state<string | undefined>();
  let accountErrors = $state<Record<string, string>>({});

  async function readOtherMachine(id: string): Promise<void> {
    try {
      otherSnapshots[id] = await readBackends(false, id);
    } catch {
      delete otherSnapshots[id];
    }
  }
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
  const sheetPorts: SheetPorts = $derived(createSheetPorts(id => id === machineId ? refresh() : readOtherMachine(id), sheetAccount));

  function sheetChoices(row: Row, action: SheetAction): SheetChoice[] {
    return machineCards.flatMap(({ machine, cards }) => {
      const snapshot = cardOf(cards, row);
      if (snapshot === undefined) return [];
      if (!snapshot.installed && !(action === "sign_in" && backendCanBeInstalled(snapshot))) return [];
      if (action === "sign_out" && usesMachineKey(snapshot)) return [];
      if (snapshot.installed && action !== "sign_out" && !backendCanBeSignedIn(snapshot)) return [];
      return [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }];
    });
  }
  function signsOut(key: ConversationBackendKey): boolean {
    return drivers.data?.drivers.find(driver => driver.driver_kind === key)?.signs_out === true;
  }
  function openSheet(row: Row, action: SheetAction, tick?: ReadonlySet<string>): void {
    const driver = driverFor(row.key, drivers.data?.drivers);
    // A new try starts here. What the last one said is over.
    if (results[row.key]?.outcome === "failed") delete results[row.key];
    sheetAccount = row.first ? undefined : row.id;
    sheet.open({ key: row.key, label: nameOf(row), canAddAccount: offersAdd({ ...row, first: true }),
      providerCanListLogin: driver?.provider_can_list_login === true, signOutWarning: driver?.sign_out_warning }, action, sheetChoices(row, action), tick);
  }
  const nameOf = (row: Row) => row.account === null ? row.label : `${row.label} ${row.account.name}`;
  async function changeAccount(row: Row, change: () => Promise<unknown>): Promise<void> {
    delete accountErrors[row.id];
    try { await change(); } catch (error) { accountErrors[row.id] = errorMessage(error); }
  }
  function rename(row: Row, name: string): Promise<void> {
    return changeAccount(row, async () => {
      if (sameName(accountsOf(row.key).filter(account => account.account_id !== row.id), name)) throw new Error(SAME_NAME);
      await renameAccount(row.id, name);
    });
  }
  /** Reads what the server holds of each machine, without a new check of the machine. */
  async function readCards(): Promise<void> {
    await Promise.all([accounts.refetch(), ...machineCards.map(({ machine }) => machine.machine_id === machineId
      ? readBackends(false, machineId).then(show, () => undefined) : readOtherMachine(machine.machine_id))]);
  }
  async function added(account: AgentAccount): Promise<void> {
    await readCards();
    // The query shows its new answer a moment after `refetch` resolves, so `rows` can still miss the account.
    const backend = backends.find(candidate => candidate.key === account.program);
    if (backend) openSheet({ ...backend, id: account.account_id, account, first: false }, "sign_in");
  }
  let noticeError = $state<string | null>(null);
  // A removed machine has no page of its own, so its notices show on each page.
  const notices = $derived(!machines.data ? [] : accounts.data?.removal_notices?.filter(notice => notice.machine_name === machine?.name
    || !machines.data.machines.some(listed => listed.name === notice.machine_name)) ?? []);
  async function closeNotice(noticeId: string): Promise<void> {
    noticeError = null;
    try { await closeRemovalNotice(noticeId); } catch (error) { noticeError = errorMessage(error); }
  }
  function loginLine(row: Row, shownLogin?: string): string | null {
    return loginSummary(machineCards.map(({ machine, cards }) => ({
      name: machine.name, available: machine.available, snapshot: cardOf(cards, row)
    })), shownLogin);
  }
  const MENU_LABELS = { switch: "Sign in with another account", sign_out: "Sign out", sign_in_again: "Sign in again", sign_in_elsewhere: "Sign in on another machine" } as const;
  function rowActions(row: Row): { signIn: Set<string>; nowhere: boolean; menu: PageMenuEntry[][] } {
    const actions = rowSignInActions(sheetChoices(row, "sign_in"), signsOut(row.key));
    const nowhere = actions.signIn.size > 0 && actions.signIn === actions.missing;
    return {
      // An agent that no machine has goes on the machine chosen above. The others stay one tick away.
      signIn: nowhere && actions.signIn.has(machineId) ? new Set([machineId]) : actions.signIn,
      nowhere,
      menu: [accountActions(row), actions.menu.map(item => ({
        id: item, label: MENU_LABELS[item],
        run: () => item === "sign_in_again" ? openSheet(row, "sign_in", actions.signedIn)
          : item === "sign_in_elsewhere" ? openSheet(row, "sign_in", actions.missing) : openSheet(row, item)
      })), [
        ...(offersAdd(row) ? [{ id: "add_account", label: "Add account", run: () => addSheet.open(row, accountsOf(row.key)) }] : []),
        ...(row.first ? [] : [{ id: "remove_account", label: "Remove account", destructive: true, run: () => removeSheet.open({ id: row.id, label: nameOf(row) }) }])
      ]].filter(group => group.length > 0)
    };
  }
  function accountActions(row: Row): PageMenuEntry[] {
    const { account } = row;
    if (account === null) return [];
    return [
      { id: "rename_account", label: "Rename", field: { value: account.name, placeholder: "Work", save: name => void rename(row, name) } },
      ...(account.is_default ? [] : [{ id: "make_default", label: "Make default", run: () => void changeAccount(row, () => makeDefaultAccount(row.id)) }])
    ];
  }
  const anyRowMenu = $derived(rows.some(row => rowActions(row).menu.length > 0));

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
      // This page reads update information outside the live model picker.
      while (!closed && !refreshError && snapshots.some(card => card.readiness.models.loading || card.accounts?.some(account => account.readiness.models.loading))) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (!closed) show(await readBackends(false, machineId));
      }
    } catch (problem) {
      refreshError = problem instanceof Error ? problem.message : "The request did not succeed.";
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

  /* The update of the home also updates the agents of each machine. */
  const updates = createQuery(() => queries.updates());
  const fromHome = $derived(updates.data?.agent_programs?.find(item => item.machine_id === machineId));
  const homeUpdate = (key: string) => fromHome?.programs.find(program => program.backend_key === key);
  let retried = $state<Record<string, string>>({});
  let retryErrors = $state<Record<string, string>>({});
  /** A new try has no result until the machine finds the installed version again. */
  const retrying = (key: string) => key in retried && (fromHome?.state !== "done" || homeUpdate(key)?.retry_id === retried[key]);
  const homeUpdates = (key: string) => retrying(key) || homeUpdate(key)?.state === "updating";
  async function retryHomeUpdate(key: string): Promise<void> {
    const id = homeUpdate(key)?.retry_id, attempt = updates.data?.attempt?.attempt_id;
    if (!id || !attempt || retrying(key)) return;
    retried[key] = id;
    delete results[key];
    delete retryErrors[key];
    try {
      await mutateJson(`/api/updates/attempts/${encodeURIComponent(attempt)}/programs/${encodeURIComponent(id)}/retry`, { method: "POST" });
    } catch {
      delete retried[key];
      retryErrors[key] = "Could not start the update. Try again.";
    }
  }
  let shownStates: string | undefined;
  $effect(() => {
    const states = fromHome?.programs.map(program => program.backend_key + program.state).join();
    // The home read the new versions before it changed a result.
    if (shownStates !== undefined && states !== shownStates)
      untrack(() => void readBackends(false, machineId).then(show, () => undefined));
    shownStates = states;
  });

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
    return Boolean(snapshot?.installed && snapshot.update_advisory?.update_command);
  }
</script>

{#snippet withCommands(note: string)}
  {#each note.split("`") as part, index}{#if index % 2 === 0}{part}{:else}<code>{part}</code>{/if}{/each}
{/snippet}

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
  {#if notices.length > 0}
    <div class="backend-refresh-error"><SettingsSection first>
      {#each notices as notice (notice.notice_id)}
        <SettingsRow label={backendLabel(notice.program, drivers.data?.drivers)} tag={notice.account_name} description={notice.text}
          rowId={`removal-notice:${notice.notice_id}`} role="alert" error={noticeError}>
          {#snippet control()}<Button variant="ghost" onclick={() => void closeNotice(notice.notice_id)}>Close</Button>{/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection></div>
  {/if}
  <SettingsRead error={drivers.error} hasData={hasBackends} onRetry={() => Promise.all([drivers.refetch(), refreshError ? refresh() : null])} loadingText="Loading backends…" rows={5}>
    <SettingsSection first note={fromHome?.state === "away" || fromHome?.state === "machine" ? fromHome.note : undefined}>
      {#each rows as backend (backend.id)}
        {@const snapshot = cardOf(snapshots, backend)}
        <!-- The machine's own reason is the newest one about an install. What this page saw is older. -->
        {@const machineSaysWhy = snapshot?.installed === false && !!snapshot.install_failure}
        {@const result = updating[backend.key] || machineSaysWhy ? undefined : results[backend.key]}
        {@const home = backend.first && !updating[backend.key] ? homeUpdate(backend.key) : undefined}
        {@const homeBusy = backend.first && homeUpdates(backend.key)}
        {@const homeFailed = home?.state === "failed" && !homeBusy}
        {@const failed = homeFailed || backend.first && result?.outcome === "failed"}
        {@const pending = backend.first && results[backend.key]?.outcome === "queued" ? results[backend.key] : undefined}
        {@const { signIn: needs, nowhere, menu } = rowActions(backend)}
        {@const icon = driverFor(backend.key, drivers.data?.drivers)?.icon}
        {@const left = backend.account === null ? null : leftText(snapshot)}
        <SettingsRow label={backend.label} tag={backend.account === null ? undefined : `${backend.account.name}${backend.account.is_default ? ", default" : ""}`}
          rowId={`backends:${backend.id}`} value={left === null ? undefined : { text: left }}
          error={failed ? `${backend.label} ${snapshot?.installed === false ? "install" : "update"} failed on ${machineName}. ${homeFailed ? home.step ?? "The reason was not saved." : result?.detail}` : accountErrors[backend.id] ?? null}>
          {#snippet lead()}{#if icon}<img class="backend-mark" src={icon.url} alt="" data-mono-mark={icon.monochrome || undefined} />{/if}{/snippet}
          {#snippet description()}
            {@const login = backend.account && snapshot?.readiness.login.state === "signed_in" ? snapshot.identity?.account_label : null}
            {@const email = backend.account && accountEmail(login, [backend.account.name])}
            {@const logins = loginLine(backend, login?.includes("@") ? login : undefined)}
            {#if email}<div class="account-email" title={email}>{email}</div>{/if}
            {#if backend.first}<div><LinkedText text={backendStatus(snapshot, { refreshing, refreshError, checksForUpdates: backend.checksForUpdates })} standalone /></div>{/if}
            {#if backend.first && snapshot?.installed === false && !snapshot.readiness.models.loading && !updating[backend.key]}
              {@const note = snapshot.install_note ?? (backendCanBeInstalled(snapshot) ? null : snapshot.diagnoses[0])}
              {#if snapshot.install_failure}<div data-backend-install-failure={backend.key}>The last install failed. {snapshot.install_failure}</div>{/if}
              {#if note}
                <div class="backend-note" data-backend-manual-install={backend.key}>
                  {@render withCommands(note)}
                  {#each note.split("`").filter((part, index) => index % 2 === 1 && part.includes(" ")) as command}
                    <Button variant="ghost" onclick={() => void copyCommand(command)} aria-label={`Copy the install command of ${backend.label}`}>
                      {copiedCommand === command ? "Copied" : "Copy"}
                    </Button>
                  {/each}
                </div>
              {/if}
            {/if}
            {#if logins}<div data-backend-logins={backend.id}>{logins}</div>{/if}
            {#if snapshot?.refresh_failure && !refreshing}
              <div role="status" data-backend-card-failure={backend.id}>{cardFailureSentence(nameOf(backend), machineName, snapshot.read_at)}</div>
            {/if}
            {#if !snapshot?.refresh_failure && (!refreshing || !backend.first && snapshot?.readiness.models.loading)}
              {#if snapshot?.readiness.login.reason}<div class="backend-note" role="status">{@render withCommands(readWarning(snapshot.readiness.login) ?? "")}</div>{/if}
              {#if snapshot?.readiness.models.reason}<div role="status">{readWarning(snapshot.readiness.models)}</div>{/if}
            {/if}
            {#if pending?.workers}
              <div role="status">{pending.detail}. New starts wait. Cancel to let them start without the update.</div>
            {:else if backend.first && result && !failed}<div role="status">{result.detail}</div>
            {:else if home?.state === "waiting"}<div role="status">The new version waits until active work ends.</div>
            {:else if home?.state === "updated" && home.step}<div role="status">{home.step}</div>{/if}
          {/snippet}
          {#snippet actions()}
            {#if pending?.workers}
              <Button variant="secondary" disabled={!machine?.available} onclick={() => void checkQueue(backend.key, true)}
                aria-label={`Cancel ${backend.label} update on ${machineName}`}>Cancel update</Button>
            {:else if homeFailed || home?.state === "models_failed" && snapshot?.refresh_failure && !homeBusy}
              <Button disabled={!machine?.available || refreshing} onclick={() => void retryHomeUpdate(backend.key)} aria-label={`Try the ${backend.label} update again on ${machineName}`}>Try again</Button>
            {:else if backend.first && (offersUpdate(snapshot) && home?.state !== "waiting" || updating[backend.key] || homeBusy)}
              <Button disabled={!machine?.available || !!updating[backend.key] || homeBusy || refreshing} aria-busy={!!updating[backend.key] || homeBusy} onclick={() => void update(backend.key)} aria-label={`Update ${backend.label} on ${machineName}`}>
                {!updating[backend.key] && !homeBusy ? "Update" : snapshot?.installed === false ? "Installing…" : "Updating…"}
              </Button>
            {/if}
            {#if needs.size > 0 && !(nowhere && updating[backend.key])}
              <Button variant={nowhere ? "secondary" : "primary"} onclick={() => openSheet(backend, "sign_in", needs)} data-backend-sign-in-start={backend.id}>{nowhere && snapshot?.install_failure ? "Try again" : "Sign in"}</Button>
            {/if}
          {/snippet}
          {#snippet control()}
            {#if menu.length > 0}<PageActionsMenu label={backend.account === null ? `${backend.label} sign-in` : `${nameOf(backend)} account`} groups={menu} />
            {:else if anyRowMenu}<span class="settings-menu-slot" aria-hidden="true"></span>{/if}
          {/snippet}
          {#snippet after()}
            {#if backend.first && retryErrors[backend.key]}<p class="settings-note" role="alert">{retryErrors[backend.key]}</p>{/if}
            {#if backend.first && queueErrors[backend.key]}<p class="settings-note" role="alert">{queueErrors[backend.key]}</p>{/if}
            {#if failed && result?.output_tail}
              <details class="backend-output"><summary>Update output</summary><pre class="settings-code backend-codebox">{result.output_tail}</pre></details>
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  </SettingsRead>
</SettingsPage>
<BackendSignInSheet bind:this={sheet} ports={sheetPorts} />
<AddAccountSheet bind:this={addSheet} onAdded={account => void added(account)} />
<RemoveAccountSheet bind:this={removeSheet} onRemoved={() => void readCards()} />

<style>
  .account-email { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .backend-refresh-error { margin-bottom:var(--page-block-gap); }
  .backend-mark { display:block; width:18px; height:18px; }
  .backend-note code { font-family:var(--font-mono); overflow-wrap:anywhere; color:var(--tone-secondary); }
  .settings-menu-slot { width:var(--button-height); }
  @media (pointer: coarse) { .settings-menu-slot { width:40px; } }
  .backend-output summary { width:max-content; cursor:pointer; font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .backend-output summary:hover { color:var(--tone-secondary); }
  .backend-codebox { margin-top:var(--space-2); padding-right:var(--space-3); }
</style>
