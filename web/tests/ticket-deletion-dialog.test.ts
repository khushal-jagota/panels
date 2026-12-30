// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import type { CloudProblem } from "../../server/shared/cloud";

import ManagerRetirementDialog from "../src/components/ManagerRetirementDialog.svelte";
import TicketDeletionDialog from "../src/components/TicketDeletionDialog.svelte";
import CloudProblemWithQueryClient from "./fixtures/CloudProblemWithQueryClient.svelte";

// Risk: the confirmation collapses while the delete runs, or a second press sends a second delete.
// Risk: a step at a cloud computer that is no delete deletes it, for example while its billing page is not known.
// Risk: the same dialog opens again while a preview or a save request is still in flight.
it("keeps each confirmation with the current selection and action", async () => {
  let answer!: (response: Response) => void;
  const request = vi.fn((_url: string, init?: RequestInit) => init?.method === "DELETE"
    ? new Promise<Response>(resolve => { answer = resolve; })
    : Promise.resolve(Response.json({ title: "Old job", manager_id: null, stop_required: false, blocks: [], confirmation: "c" })));
  vi.stubGlobal("fetch", request);
  const view = mount(TicketDeletionDialog, { target: document.body });
  flushSync();
  view.open("t_1", null);
  const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent!.trim() === name)!;
  await vi.waitFor(() => expect(button("Delete")).toBeTruthy());
  const press = button("Delete");

  press.click();
  press.click();
  flushSync();
  expect(document.querySelector("h2")!.textContent).toBe("Delete “Old job”?");
  expect(button("Cancel").disabled).toBe(true);
  expect(document.querySelector('[role="status"]')!.textContent).toBe("Deleting task…");
  await vi.waitFor(() => expect(answer).toBeTruthy());
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);

  answer(Response.json({ error: { code: "invalid_state", message: "The disk is full." } }, { status: 409 }));
  await vi.waitFor(() => expect(document.querySelector("dialog")!.textContent).toContain("The disk is full."));
  expect(button("Close").disabled).toBe(false);
  await unmount(view);

  const motion = vi.spyOn(Element.prototype, "animate").mockReturnValue({ cancel() {}, finished: Promise.resolve() } as unknown as Animation);
  const finishRequests = () => new Promise(resolve => setTimeout(resolve, 0));
  const preview = (title: string) => Response.json({ title, open: 1, done: 0, blocks: [], confirmation: title });
  let first!: (response: Response) => void;
  request.mockImplementation(url => {
    if (url.includes("managers?")) return Promise.resolve(Response.json({ managers: [] }));
    if (url.includes("/m_1/")) return new Promise(resolve => { first = resolve; });
    return Promise.resolve(preview("Garden"));
  });
  const manager = mount(ManagerRetirementDialog, { target: document.body });
  flushSync();
  manager.open("m_1");
  await vi.waitFor(() => expect(first).toBeDefined());
  button("Close").click();
  await vi.waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));
  manager.open("m_2");
  await vi.waitFor(() => expect(button("Delete")).toBeTruthy());
  first(preview("Orchard"));
  await finishRequests();
  expect.soft(document.querySelector("h2")!.textContent).toBe("Delete “Garden”?");
  await unmount(manager);
  motion.mockRestore();

  let workspace!: (response: Response) => void, sent!: (response: Response) => void;
  request.mockClear().mockImplementation((url, init) => {
    if (url.includes("resource-body")) return new Promise(resolve => { workspace = resolve; });
    if (url.endsWith("/conversation/send")) return new Promise(resolve => { sent = resolve; });
    if (init?.method === "DELETE") return Promise.resolve(Response.json({}, { status: 409 }));
    return Promise.resolve(Response.json({ title: "Seeds", manager_id: null, cloud: { kept: [], count: 1 }, blocks: [], confirmation: "seeds" }));
  });
  const worker = mount(TicketDeletionDialog, { target: document.body });
  flushSync();
  worker.open("t_2", null);
  await vi.waitFor(() => expect(button("Push it first")).toBeTruthy());
  button("Push it first").click();
  await vi.waitFor(() => expect(workspace).toBeDefined());
  const remove = button("Delete with the work");
  remove.click();
  workspace(Response.json({ key: "/api/tickets/t_2/workspace", epoch: "e", revision: "1", body: { conversation_id: "garden" } }));
  await vi.waitFor(() => expect(sent).toBeDefined());
  remove.click();
  await finishRequests();
  expect.soft(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  sent(Response.json({ error: { code: "invalid_state", message: "Try later." } }, { status: 409 }));
  await vi.waitFor(() => expect(document.querySelector("dialog")!.textContent).toContain("Try later."));
  await unmount(worker);

  request.mockClear().mockImplementation(() => Promise.resolve(Response.json({}, { status: 500 })));
  const deletes = () => request.mock.calls.filter(([url]) => String(url).endsWith("/delete-with-work")).length;
  const pressTwice = async (problem: CloudProblem) => {
    const line = mount(CloudProblemWithQueryClient, { target: document.body, props: { problem } });
    flushSync();
    for (const step of [...document.querySelectorAll<HTMLElement>("[data-cloud-problem] .actions :is(a, button)")])
      for (let press = 0; press < 2; press += 1) { step.click(); await new Promise(resolve => setTimeout(resolve, 20)); flushSync(); }
    const words = document.querySelector("[data-cloud-problem]")!.textContent;
    await unmount(line);
    return words;
  };
  for (const kind of ["plan_full", "payment", "lost"] as const) await pressTwice({ kind });
  expect(deletes()).toBe(0);
  const words = await pressTwice({ kind: "work_not_pushed", kept: [], count: 1 });
  expect(words).toContain("Delete");
  // Loose files keep the computer too, and no push can save them.
  expect(words).toContain("unsaved work");
  const asked = request.mock.calls.map(([, init]) => String(init?.body)).find(body => body.includes("Push everything"));
  expect(asked).toMatch(/artifacts\/.*Delete your own files/);
  expect(deletes()).toBe(1);
});
