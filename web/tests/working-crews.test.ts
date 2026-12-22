// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { flushSync, mount, unmount } from "svelte";
import { expect, test } from "vitest";
import type { ViewWorkingTicket } from "../src/lib/navigation/contracts";
import { queries } from "../src/lib/queryCatalogue";
import { EXTERNAL_LOCALE } from "../src/lib/ticketMachines";
import WorkingCrews from "./fixtures/WorkingCrews.svelte";

// Distinct risk: the query library throws when its result array gets shorter by two or more, and
// then every crew stays as it was. No other test runs this query with a list that gets shorter.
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
