import { PlannerFetchError } from "../api";
import { createEmployeeConfigurationEditor } from "../conversation/employeeConfigurationEditor.svelte";
import type { EmployeeConfigurationSnapshot } from "../types";
import { errorMessage } from "../ui";
import { saveFailureText } from "./saveFailure";
import { same } from "./workflowEdits";

export type ModelDoor = {
  save: (next: EmployeeConfigurationSnapshot, from: EmployeeConfigurationSnapshot) => Promise<EmployeeConfigurationSnapshot>;
  read: () => Promise<EmployeeConfigurationSnapshot>;
};

/** A model in Settings that saves as soon as a person chooses it. */
export function createModelSetting(value: () => EmployeeConfigurationSnapshot, door: () => ModelDoor, worker = true) {
  // Save can finish before the query refreshes. Each open starts from the last saved value.
  let saved = $derived(value());
  let original: EmployeeConfigurationSnapshot;

  async function send(next: EmployeeConfigurationSnapshot): Promise<EmployeeConfigurationSnapshot> {
    const from = original;
    const { save, read } = door();
    try {
      return await save(next, from);
    } catch (failure) {
      if (!(failure instanceof PlannerFetchError) || !["revision_conflict", "timeout", "network"].includes(failure.code)) throw failure;
      const stored = await read().catch(() => { throw failure; });
      if (same(stored, next)) return stored;
      if (same(stored, from)) throw failure;
      saved = stored;
      throw new PlannerFetchError(failure.message, "revision_conflict");
    }
  }

  const editor = createEmployeeConfigurationEditor(() => saved, async (next) => (saved = await send(next)), undefined, worker);
  const error = $derived(editor.saveError
    ? saveFailureText(editor.saveError, "Could not save. Regular Staff did not change the model.")
    : editor.backendsError ? errorMessage(editor.backendsError) : editor.workerOnly ? "This program can only run Workers. Choose another program." : null);
  return {
    editor,
    get error() { return error; },
    /** The picker opens, and the choice starts from what it shows. */
    open() { original = saved; }
  };
}
