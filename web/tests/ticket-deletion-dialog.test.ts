// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import TicketDeletionDialog from "../src/components/TicketDeletionDialog.svelte";

// Risk: the confirmation collapses while the delete runs, or a second press sends a second delete.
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
});
