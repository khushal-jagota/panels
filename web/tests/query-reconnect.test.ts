import { onlineManager, QueryObserver } from "@tanstack/svelte-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../src/lib/queryClient";
import { queries } from "../src/lib/queryCatalogue";
import { createResourceCoordinator } from "../src/lib/resourceVersions/coordinator";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  queryClient.unmount();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("queryClient reconnect and versioned chief resources", () => {
  it("skips TanStack Query refetchOnReconnect for change-stream queries but still refetches followsChangeStream: false queries", async () => {
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(
      false,
    );
    expect(typeof queryClient.getDefaultOptions().queries?.refetchOnReconnect).toBe(
      "function",
    );

    queryClient.mount();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        calls.push(input);
        return jsonResponse({ value: calls.length });
      }),
    );

    const streamObserver = new QueryObserver(queryClient, {
      queryKey: ["reconnect-stream"],
      queryFn: async () => (await fetch("/api/reconnect-stream")).json(),
    });
    const standaloneObserver = new QueryObserver(queryClient, {
      queryKey: ["reconnect-standalone"],
      queryFn: async () => (await fetch("/api/reconnect-standalone")).json(),
      meta: { followsChangeStream: false },
    });
    const stopStream = streamObserver.subscribe(() => {});
    const stopStandalone = standaloneObserver.subscribe(() => {});
    await Promise.all([streamObserver.refetch(), standaloneObserver.refetch()]);
    expect(calls).toEqual(["/api/reconnect-stream", "/api/reconnect-standalone"]);

    calls.length = 0;
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await vi.waitFor(() => {
      expect(calls).toEqual(["/api/reconnect-standalone"]);
    });

    stopStream();
    stopStandalone();
  });

  it("reconciles workers, skillsHome, and startingFiles via /api/resource-versions and skips body fetches when unchanged", async () => {
    let skillsRev = "skills:1:1";
    let workersRev = "workers-v1";
    let startingRev = "starting-v1";
    queryClient.mount();
    const calls: string[] = [];

    const revFor = (key: string) => {
      if (key === "/api/skills") return skillsRev;
      if (key === "/api/workers") return workersRev;
      if (key === "/api/starting-files") return startingRev;
      return null;
    };

    const bodyFor = (key: string) => {
      if (key === "/api/skills") return { skills: [{ name: skillsRev }] };
      if (key === "/api/workers")
        return { workers: [], chief_of_staff: { label: workersRev } };
      if (key === "/api/starting-files")
        return { starting_files: [{ path: startingRev }] };
      return {};
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://panels");
        const key = url.searchParams.get("key") ?? "";
        calls.push(`${url.pathname}:${key}`);
        if (url.pathname === "/api/resource-versions") {
          const keys = JSON.parse(url.searchParams.get("keys")!) as string[];
          return jsonResponse({
            epoch: "e1",
            resources: keys.map((item) => ({
              key: item,
              revision: revFor(item),
            })),
          });
        }
        if (url.pathname === "/api/resource-body") {
          return jsonResponse({
            epoch: "e1",
            key,
            revision: revFor(key),
            body: bodyFor(key),
          });
        }
        throw new Error(`Unexpected unversioned fetch: ${url.pathname}`);
      }),
    );

    const observers = [
      new QueryObserver(queryClient, queries.workers()),
      new QueryObserver(queryClient, queries.skillsHome()),
      new QueryObserver(queryClient, queries.startingFiles()),
    ];
    const unsubscribes = observers.map((observer) =>
      observer.subscribe(() => {}),
    );

    await Promise.all(observers.map((observer) => observer.refetch()));
    expect(
      calls.filter((call) => call.startsWith("/api/resource-body:")),
    ).toHaveLength(3);

    // Unrelated DB commit: coordinator checks /api/resource-versions and fetches ZERO bodies
    calls.length = 0;
    const coordinator = createResourceCoordinator(queryClient);
    await coordinator.refresh();
    expect(calls).toEqual(["/api/resource-versions:"]);

    // Only /api/skills changes: only /api/skills body is fetched
    calls.length = 0;
    skillsRev = "skills:1:2";
    await coordinator.refresh();
    expect(calls).toEqual([
      "/api/resource-versions:",
      "/api/resource-body:/api/skills",
    ]);

    unsubscribes.forEach((stop) => stop());
    coordinator.stop();
  });
});
