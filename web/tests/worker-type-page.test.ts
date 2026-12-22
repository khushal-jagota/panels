// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import WorkerTypeWorkflow from "../src/components/settings/workerType/WorkerTypeWorkflow.svelte";
import type { WorkerTypeRecord } from "../src/lib/types";

const record: WorkerTypeRecord = {
  worker_type: "sample", label: "Sample", guidance: "Every stage",
  stages: [
    { id: "needs_brief", label: "Brief", gating_field: "brief", is_terminal: false, ownership_mode: "worker", instructions: "- Old words" },
    { id: "done", label: "Done", gating_field: null, is_terminal: true, ownership_mode: null }
  ],
  fields: [{ id: "brief", label: "Brief" }],
  profile: { specialist_skill: "s", default_model: "", default_reasoning_effort: null, toolset_profile: "default", default_backend: "codex" }
};

// Risk: the page drops or hides text when a save fails and the person leaves and comes back. The
// saves live longer than the page, so a value that belongs to the first page stops in the second.
it("shows text that did not save when the person comes back, and saves an emptied list as empty", async () => {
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
  const open = async () => { const page = mount(WorkerTypeWorkflow, { target: document.body, props: { record } }); await pause(); return page; };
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
});
