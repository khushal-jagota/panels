// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import WorkerTypeWorkflow from "../src/components/settings/workerType/WorkerTypeWorkflow.svelte";
import { applyChange, type WorkflowChange } from "../src/lib/settings/workflowEdits";
import type { WorkerTypeRecord } from "../src/lib/types";
import { reactiveProps } from "./support/reactiveProps.svelte";
import { run, stepsOf, type Mode } from "./support/workerTypeSimulation";

const record: WorkerTypeRecord = {
  worker_type: "sample", label: "Sample", guidance: "Every stage",
  stages: [
    { id: "needs_brief", label: "Brief", gating_field: "brief", is_terminal: false, ownership_mode: "worker", instructions: "- Old words" },
    { id: "done", label: "Done", gating_field: null, is_terminal: true, ownership_mode: null }
  ],
  fields: [{ id: "brief", label: "Brief" }],
  profile: { specialist_skill: "s", default_model: "", default_reasoning_effort: null, toolset_profile: "default", default_backend: "codex" }
};

// Risk: the page saves each change by itself, and a fault loses text that a person typed or writes
// over the text of somebody else. The simulation covers the order of saves, reads and lost answers.
// The page covers what it cannot see: a return to the page, and a window that loses the focus.
it("keeps every typed text, in random runs of the saves and on the page", async () => {
  const calm: Mode = { other: true, faults: false, readFails: false, oldReads: false, windowBlur: false, http5: false, refuse: false, late: false };
  const rough: Mode = { other: true, faults: true, readFails: true, oldReads: false, windowBlur: true, http5: true, refuse: true, late: true };
  const modes: Mode[] = [calm, rough, { ...rough, oldReads: true }, { ...calm, other: false, faults: true }];
  const broken: string[] = [];
  for (const [index, mode] of modes.entries())
    for (let seed = 1; seed <= 150; seed += 1)
      for (const rule of await run(stepsOf(seed), mode)) broken.push(`mode ${index}, seed ${seed}: ${rule}`);
  expect(broken).toEqual([]);

  Object.assign(HTMLElement.prototype, { animate: () => ({ finished: Promise.resolve(), ready: Promise.resolve(), cancel() {} }), scrollTo() {} });
  const sent: string[] = [];
  let online = false;
  vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
    if (!online) throw new TypeError("offline");
    const { edited_from: _from, ...next } = JSON.parse(String(init?.body ?? "{}"));
    if (next.stages) sent.push(next.stages[0].instructions);
    return new Response(JSON.stringify(next.stages ? next : record));
  });
  const pause = async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise((done) => setTimeout(done)); flushSync(); };
  const props = reactiveProps({ record });
  const open = async () => { const page = mount(WorkerTypeWorkflow, { target: document.body, props }); await pause(); return page; };
  const editor = () => document.querySelector<HTMLElement>("[data-open-stage] .ed")!;
  const write = async (words: string) => {
    editor().dispatchEvent(new FocusEvent("focus"));
    editor().querySelector("li")!.textContent = words;
    editor().dispatchEvent(new InputEvent("input", { bubbles: true }));
    editor().dispatchEvent(new FocusEvent("blur"));
    await pause();
  };

  const first = await open();
  await write("Typed words");
  expect(document.querySelector("[data-not-saved]")?.textContent).toContain("Try again");
  await unmount(first);
  const second = await open();
  expect(editor().textContent).toContain("Typed words");
  await write("Later words");
  expect(editor().textContent).toContain("Later words");

  online = true;
  await write("");
  expect(sent).toEqual([""]);

  // The person goes back while the name of a new stage is still under the cursor.
  document.querySelector<HTMLElement>("[data-add-stage]")!.click();
  await pause();
  const name = document.querySelector<HTMLInputElement>("[data-open-stage^=needs_step] input.stage-name")!;
  name.dispatchEvent(new FocusEvent("focus"));
  name.value = "Check";
  name.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await pause();
  sent.length = 0;
  await unmount(second);
  await pause();
  expect(sent).toHaveLength(1);

  // The window loses the focus while the person types a name, and somebody changes that stage.
  const elsewhere = async (change: WorkflowChange) => { props.record = applyChange(props.record, change); await pause(); };
  props.record = { ...record, worker_type: "other", stages: [record.stages[0]!, { ...record.stages[0]!, id: "needs_plan", label: "Plan", gating_field: "plan" }, record.stages[1]!], fields: [...record.fields, { id: "plan", label: "Plan" }] };
  await open();
  document.querySelector<HTMLElement>("[data-path-stage=needs_plan]")!.click();
  await pause();
  const plan = () => document.querySelector<HTMLInputElement>("[data-open-stage=needs_plan] input.stage-name")!;
  plan().focus();
  plan().value = "Mine";
  plan().dispatchEvent(new InputEvent("input", { bubbles: true }));
  await pause();
  for (const type of ["blur", "focusout"]) plan().dispatchEvent(new FocusEvent(type, { bubbles: type === "focusout" }));
  await elsewhere({ kind: "name", stage: "needs_plan", value: "Theirs" });
  for (const type of ["focus", "focusin"]) plan().dispatchEvent(new FocusEvent(type, { bubbles: type === "focusin" }));
  await elsewhere({ kind: "remove", stage: "needs_plan" });
  expect(plan().value).toBe("Mine");
  plan().blur();
  await pause();
  expect(document.querySelector("[data-not-saved]")?.textContent).toContain("This stage was removed.");
}, 30_000);
