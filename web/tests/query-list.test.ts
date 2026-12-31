// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { flushSync, mount, unmount } from "svelte";
import { expect, test, vi } from "vitest";
import QueryList from "./fixtures/QueryList.svelte";

// Distinct risks of @tanstack/svelte-query, which only a mounted page shows. Before 6.1.42 it throws when a
// result array gets shorter by two or more at once. It also announces only what a page has read, so a page that
// joins two reads with `&&` can miss the second one's answer when that answer comes first.
test("a page shows every answer of its reads, also when they leave together or come out of order", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const name of ["one", "two"]) client.setQueryData([name], name);
  const answer: ((value: string) => void)[] = [];
  const read = (index: number) => () => new Promise<string>((resolve) => { answer[index] = resolve; });
  const page = mount(QueryList, { target: document.body, props: { client, first: ["one", "two"], joined: [read(0), read(1)] } });
  flushSync();
  const list = () => document.querySelector("p")!.textContent;
  expect(list()).toBe('["one","two"]');
  flushSync(() => page.show([]));
  expect(list()).toBe("[]");
  answer[1]!("right");
  await vi.waitFor(() => expect(client.getQueryData(["right"])).toBe("right"));
  answer[0]!("left");
  await vi.waitFor(() => expect(document.querySelector("output")!.textContent).toBe("both"));
  void unmount(page);
});
