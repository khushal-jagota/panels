import { afterEach, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/svelte-query";
import { queries } from "../src/lib/queryCatalogue";

afterEach(() => vi.unstubAllGlobals());

it("keeps machine health reads independent in the query cache", async () => {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const machine = new URL(input, "https://panels.invalid").searchParams.get("machine_id");
    calls.push(machine ?? "missing");
    return new Response(JSON.stringify({mode: "remote", presence: machine === "awake" ? "present" : "not_heard_from"}),
      {headers: {"content-type": "application/json"}});
  });
  try {
    const awake = await client.fetchQuery(queries.executorHealth("awake"));
    const away = await client.fetchQuery(queries.executorHealth("away"));
    const awakeAgain = await client.fetchQuery(queries.executorHealth("awake"));
    expect(awake.body.presence).toBe("present");
    expect(away.body.presence).toBe("not_heard_from");
    expect(awakeAgain.body.presence).toBe("present");
    expect(calls).toEqual(["awake", "away"]);
  } finally { client.clear(); }
});
