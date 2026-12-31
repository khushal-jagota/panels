// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { flushSync, mount, unmount } from "svelte";
import { expect, test, vi } from "vitest";
import type { ViewWorkingTicket } from "../src/lib/navigation/contracts";
import { queries } from "../src/lib/queryCatalogue";
import { EXTERNAL_LOCALE } from "../src/lib/ticketMachines";
import { workspaceRailWash } from "../src/lib/workspaceRailWash";
import WorkingCrews from "./fixtures/WorkingCrews.svelte";

test("a crew stays live when two machines leave it at once", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const at = (id: string, machine_id: string, locale: string) =>
    ({ id, parent_kind: "manager", parent_id: "m", machine_id, locale }) as ViewWorkingTicket;
  const away = ["one", "two"].map((machine) => {
    client.setQueryData(queries.executorHealth(machine).queryKey, { body: { mode: "remote", presence: "present" } } as never);
    return at(`t-${machine}`, machine, EXTERNAL_LOCALE);
  });
  const home = at("t-home", "home", "home");
  const crews = mount(WorkingCrews, { target: document.body, props: { client, first: [home, ...away] } });
  flushSync();
  expect(document.body.textContent).toBe('["t-home","t-one","t-two"]');
  flushSync(() => crews.show([home]));
  expect(document.body.textContent).toBe('["t-home"]');
  flushSync(() => crews.show([home, ...away]));
  expect(document.body.textContent).toBe('["t-home","t-one","t-two"]');
  void unmount(crews);
});

test("searches the sidebar for its open row only when the rows or the open page change", async () => {
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  document.body.innerHTML = `<div class="active-work-scroll"><section class="manager-card" data-rail-motion="card:a"><div class="identity"><a class="item-head" aria-current="page">A</a></div><a class="worker-row"><span class="mark">Row</span></a></section></div>`;
  const root = document.querySelector<HTMLElement>(".active-work-scroll")!;
  const wash = workspaceRailWash(root);
  const frames = () => new Promise((done) => setTimeout(done, 80));
  await frames();
  const searches = vi.spyOn(root, "querySelector");
  // A working mark turns: classes and styles change, and no row does.
  for (let turn = 0; turn < 5; turn++) { root.querySelectorAll<HTMLElement>(".mark").forEach((mark) => { mark.className = `mark turn-${turn}`; }); await frames(); }
  expect(searches).not.toHaveBeenCalled();
  root.querySelectorAll(".item-head")[0].removeAttribute("aria-current");
  await frames();
  expect(searches).toHaveBeenCalled();
  wash.destroy();
  vi.unstubAllGlobals();
});
