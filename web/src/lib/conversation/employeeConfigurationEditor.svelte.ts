import { onDestroy } from "svelte";
import { createQuery } from "@tanstack/svelte-query";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import type { EmployeeConfigurationSnapshot } from "../types";
import { driverFor, nonWorkerBackends } from "../drivers/presentation";
import { resolveModelPicker } from "./modelPicker";
import { accountCards, chosenAccountId } from "./accountCards";
import { shownReadError } from '../connectionSign';

export function createEmployeeConfigurationEditor(
  incoming: () => EmployeeConfigurationSnapshot,
  save: (next: EmployeeConfigurationSnapshot) => Promise<EmployeeConfigurationSnapshot>,
  read: (refresh?: boolean) => ReturnType<typeof queries.backends> = queries.backends,
  worker = true
) {
  let selected = $state<EmployeeConfigurationSnapshot>({ ...incoming() });
  let lastIncomingSignature = "";
  /** The row of the other program whose models the open picker lists. Only the choice of a model saves it. */
  let browsed = $state<string | null>(null);
  const catalogue = createQuery(() => read(), () => queryClient);
  const accounts = createQuery(() => ({ ...queries.agentAccounts(), enabled: incoming().employee_account_id !== undefined }), () => queryClient);
  const drivers = createQuery(() => queries.drivers(), () => queryClient);
  let backends = $derived(worker ? catalogue.data ?? [] : nonWorkerBackends(catalogue.data ?? [], drivers.data?.drivers));
  let saving = $state(false);
  let saveError = $state<unknown>(null);
  let disposed = false;
  /** A Worker type names no account, so its value has no such field and its picker has one row for each program. */
  let namesAccount = $derived(selected.employee_account_id !== undefined);
  let cards = $derived(accountCards(backends));
  let savedRow = $derived(namesAccount ? chosenAccountId(backends, selected.employee_backend, selected.employee_account_id) : selected.employee_backend);
  let snapshot = $derived(cards.find(card => card.account_id === (browsed ?? savedRow))
    ?? backends.find(card => card.backend_key === selected.employee_backend) ?? null);
  let savedPicker = $derived(resolveModelPicker({
    backendKey: selected.employee_backend,
    drivers: drivers.data?.drivers,
    model: selected.employee_launch_model,
    reasoningEffort: selected.employee_launch_reasoning_effort,
    accountId: selected.employee_account_id,
    removedAccounts: accounts.data?.removed_accounts,
    backends
  }));
  // Another backend starts with no model: its default is not a choice until the User makes it.
  let picker = $derived(browsed === null ? savedPicker : resolveModelPicker({
    backendKey: snapshot?.backend_key ?? null,
    accountId: namesAccount ? browsed : undefined,
    drivers: drivers.data?.drivers,
    model: null,
    reasoningEffort: null,
    defaultModel: "",
    backends
  }));

  $effect(() => {
    const value = incoming();
    const signature = JSON.stringify([
      value.employee_backend, value.employee_launch_model, value.employee_launch_reasoning_effort, value.employee_account_id
    ]);
    if (disposed || saving || signature === lastIncomingSignature) return;
    lastIncomingSignature = signature;
    selected = { ...value };
  });

  /** Reads the models again. It throws only a failure that `backendsError` does not show. */
  async function loadBackends(): Promise<void> {
    try {
      await queryClient.fetchQuery({...read(true), staleTime: 0});
    } catch (error) {
      if (!shownReadError(error, catalogue.data !== undefined)) throw error;
    }
  }

  async function persist(next: EmployeeConfigurationSnapshot): Promise<void> {
    if (disposed || saving) return;
    const previous = selected;
    selected = { ...next };
    saving = true;
    saveError = null;
    try {
      const saved = await save(next);
      if (!disposed) selected = {
        employee_backend: saved.employee_backend,
        employee_launch_model: saved.employee_launch_model,
        employee_launch_reasoning_effort: saved.employee_launch_reasoning_effort,
        ...(namesAccount ? { employee_account_id: saved.employee_account_id ?? null } : {})
      };
    } catch (error) {
      if (!disposed) {
        selected = previous;
        saveError = error;
      }
    } finally {
      if (!disposed) saving = false;
    }
  }

  onDestroy(() => { disposed = true; });

  return {
    get selected() { return selected; },
    get workerOnly() { return !worker && driverFor(selected.employee_backend, drivers.data?.drivers)?.worker_only; },
    get backends() { return backends; },
    get snapshot() { return snapshot; },
    get picker() { return picker; },
    /** What the row shows: the saved choice, whatever the open picker lists. */
    get savedPicker() { return savedPicker; },
    get loading() { return catalogue.isFetching; },
    get backendsError() { return shownReadError(catalogue.error, catalogue.data !== undefined); },
    get saving() { return saving; },
    get saveError() { return saveError; },
    loadBackends,
    browseBackend(row: string) {
      const card = cards.find(candidate => candidate.account_id === row);
      browsed = row === savedRow ? null : row;
      // Another account of the same program keeps the model and the reasoning, so nothing is left to choose.
      if (namesAccount && browsed !== null && card?.backend_key === selected.employee_backend) {
        browsed = null;
        void persist({ ...selected, employee_account_id: row });
      }
    },
    stopBrowsing() { browsed = null; },
    chooseModel(model: string, reasoningEffort: string | null) {
      void persist({
        employee_backend: snapshot?.backend_key ?? selected.employee_backend,
        employee_launch_model: model,
        employee_launch_reasoning_effort: reasoningEffort,
        ...(!namesAccount ? {} : { employee_account_id: browsed === null ? selected.employee_account_id : snapshot?.accounts ? browsed : null })
      });
    }
  };
}
