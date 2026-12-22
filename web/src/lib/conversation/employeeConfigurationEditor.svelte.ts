import { onDestroy } from "svelte";
import { createQuery } from "@tanstack/svelte-query";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import type { EmployeeConfigurationSnapshot } from "../types";
import { resolveModelPicker } from "./modelPicker";
import { type ConversationBackendKey } from "./wire";
import { shownReadError } from '../connectionSign';

/** Instance-local selection and persistence shared by Ticket setup and launch defaults. */
export function createEmployeeConfigurationEditor(
  incoming: () => EmployeeConfigurationSnapshot,
  save: (next: EmployeeConfigurationSnapshot) => Promise<EmployeeConfigurationSnapshot>,
  read: (refresh?: boolean) => ReturnType<typeof queries.backends> = queries.backends
) {
  let selected = $state<EmployeeConfigurationSnapshot>({ ...incoming() });
  let lastIncomingSignature = "";
  /** The backend whose models the open picker lists. Only the choice of a model saves it. */
  let browsed = $state<ConversationBackendKey | null>(null);
  const catalogue = createQuery(() => read(), () => queryClient);
  const drivers = createQuery(() => queries.drivers(), () => queryClient);
  let backends = $derived(catalogue.data ?? []);
  let saving = $state(false);
  let saveError = $state<unknown>(null);
  let disposed = false;
  let backendKey = $derived(browsed ?? selected.employee_backend as ConversationBackendKey);
  let snapshot = $derived(backends.find((candidate) => candidate.backend_key === backendKey) ?? null);
  let savedPicker = $derived(resolveModelPicker({
    backendKey: selected.employee_backend,
    drivers: drivers.data?.drivers,
    model: selected.employee_launch_model,
    reasoningEffort: selected.employee_launch_reasoning_effort,
    backends
  }));
  // Another backend starts with no model: its default is not a choice until the User makes it.
  let picker = $derived(browsed === null ? savedPicker : resolveModelPicker({
    backendKey: browsed,
    drivers: drivers.data?.drivers,
    model: null,
    reasoningEffort: null,
    defaultModel: "",
    backends
  }));

  $effect(() => {
    const value = incoming();
    const signature = JSON.stringify([
      value.employee_backend, value.employee_launch_model, value.employee_launch_reasoning_effort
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
        employee_launch_reasoning_effort: saved.employee_launch_reasoning_effort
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
    browseBackend(backend: ConversationBackendKey) {
      browsed = backend === selected.employee_backend ? null : backend;
    },
    stopBrowsing() { browsed = null; },
    chooseModel(model: string, reasoningEffort: string | null) {
      void persist({
        employee_backend: backendKey,
        employee_launch_model: model,
        employee_launch_reasoning_effort: reasoningEffort
      });
    }
  };
}
