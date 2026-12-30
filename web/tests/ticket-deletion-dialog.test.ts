// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import type { CloudProblem } from "../../server/shared/cloud";

import TicketDeletionDialog from "../src/components/TicketDeletionDialog.svelte";
import CloudProblemWithQueryClient from "./fixtures/CloudProblemWithQueryClient.svelte";

// Risk: the confirmation collapses while the delete runs, or a second press sends a second delete.
// Risk: a step at a cloud computer that is no delete deletes it, for example while its billing page is not known.
it("keeps the confirmation and sends one delete until the server says why it failed", async () => {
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

  request.mockImplementation(() => Promise.resolve(Response.json({}, { status: 500 })));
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
