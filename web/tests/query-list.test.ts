// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { flushSync, mount, unmount } from "svelte";
import { expect, test } from "vitest";
import QueryList from "./fixtures/QueryList.svelte";

// Distinct risk: @tanstack/svelte-query before 6.1.42 throws when a result array gets shorter by two or
// more at once, and the page then keeps the old answers. Review and the machine pages read such lists.
test("a page shows an empty list at once when both of its answers leave together", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const name of ["one", "two"]) client.setQueryData([name], name);
  const page = mount(QueryList, { target: document.body, props: { client, first: ["one", "two"] } });
  flushSync();
  expect(document.body.textContent).toBe('["one","two"]');
  flushSync(() => page.show([]));
  expect(document.body.textContent).toBe("[]");
  void unmount(page);
});
