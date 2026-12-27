// @vitest-environment happy-dom
import { readiness } from "./support/backendReadiness";
import { flushSync, mount, tick, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import SettingsModelRow from "../src/components/settings/SettingsModelRow.svelte";
import { PlannerFetchError } from "../src/lib/api";
import type { BackendSnapshot } from "../src/lib/conversation/wire";
import { CHANGED_ELSEWHERE } from "../src/lib/settings/saveFailure";
import { queries } from "../src/lib/queryCatalogue";
import { queryClient } from "../src/lib/queryClient";
import type { EmployeeConfigurationSnapshot } from "../src/lib/types";
import { DRIVERS } from "./support/drivers";

function card(backend_key: string, models: string[]): BackendSnapshot {
  return {
    backend_key, installed: true, readiness: readiness(), executable_path: null, version: null, identity: null,
    available_models: models.map((model_id) => ({ model_id, display_name: model_id, enabled: true })),
    default_model_id: models[0], reasoning_effort_options: [], cached_usage: null, update_advisory: null, diagnoses: []
  };
}

// Risk: the row names a model that nobody saved, a look at another backend saves by itself, or a
// refused choice hides the newer model.
// The saved model is in no list, because a list decides only what the picker offers.
it("saves only a chosen model, and shows the saved one after a look elsewhere or a failed save", async () => {
  // happy-dom has no popover, and its animations reject when they are cancelled.
  Object.assign(HTMLElement.prototype, {
    showPopover() {}, hidePopover() {},
    animate: () => ({ finished: Promise.resolve(), cancel() {} })
  });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  queryClient.setQueryData(queries.drivers().queryKey, { drivers: [...DRIVERS], default_backend_instance_id: "claude" });
  queryClient.setQueryData(queries.backends().queryKey, {
    body: [card("claude", ["claude-default"]), card("codex", ["codex-default", "codex-other"])],
    epoch: "e", revision: "1", decodedBytes: 0
  });
  let refuse = true;
  const newer: EmployeeConfigurationSnapshot = { employee_backend: "claude", employee_launch_model: "newer-model", employee_launch_reasoning_effort: null };
  const onSave = vi.fn(async (next: EmployeeConfigurationSnapshot) => {
    if (refuse) throw new PlannerFetchError("Someone else changed this model.", "revision_conflict", { status: 409 });
    return next;
  });
  const app = mount(SettingsModelRow, { target: document.body, props: {
    rowId: "model", door: { save: onSave, read: async () => newer },
    value: { employee_backend: "claude", employee_launch_model: "unlisted-model", employee_launch_reasoning_effort: null }
  } });
  const press = async (selector: string) => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
    for (let turn = 0; turn < 4; turn += 1) { await tick(); await new Promise((done) => setTimeout(done)); }
    flushSync();
  };
  const trigger = "[data-conversation-picker-trigger]";
  const backend = (key: string) => `[data-conversation-backend="${key}"]`;
  const row = () => document.querySelector(".model-picker-face")!.textContent;
  const saved = row();

  // A look at another backend: the row stays, nothing there is ticked, and a close forgets it.
  await press(trigger);
  await press(backend("codex"));
  expect(row()).toBe(saved);
  expect(document.querySelectorAll('[data-conversation-picker-choice]')).toHaveLength(2);
  expect(document.querySelector("[data-conversation-picker-chosen]")).toBeNull();
  await press(trigger);
  expect(row()).toBe(saved);
  await press(trigger);
  expect(document.querySelector("[data-conversation-backend-showing]")!.getAttribute("data-conversation-backend")).toBe("claude");
  expect(onSave).not.toHaveBeenCalled();

  // A refused save shows the newer model, not the backend that was open.
  await press(backend("codex"));
  await press('[data-conversation-picker-choice="codex-other"]');
  expect(row()).toContain("Newer Model");
  expect(document.body.textContent).toContain(CHANGED_ELSEWHERE);

  refuse = false;
  await press(trigger);
  await press(backend("codex"));
  await press('[data-conversation-picker-choice="codex-other"]');
  expect(row()).not.toContain("Newer Model");
  expect(onSave).toHaveBeenLastCalledWith(
    { employee_backend: "codex", employee_launch_model: "codex-other", employee_launch_reasoning_effort: null }, newer);

  // A backend chosen before in this session is no different.
  await press(trigger);
  await press(backend("claude"));
  expect(onSave).toHaveBeenCalledTimes(2);
  await unmount(app);
});
