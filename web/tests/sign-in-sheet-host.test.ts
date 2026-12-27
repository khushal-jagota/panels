// @vitest-environment happy-dom
/** Sign in on a failed turn, when what the sheet needs does not load. The server's answers are
 * fakes, so no agent signs in. */

import { readiness } from "./support/backendReadiness";
import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import SignInSheetHost from "../src/components/settings/SignInSheetHost.svelte";
import { SIGN_IN_REQUEST_EVENT } from "../src/lib/conversation/signInRequest";

// Risk: a list that does not load makes the press do nothing, or makes the sheet say that no
// machine runs the agent. An agent with no sign-in needs other advice than a failed read.
it("says what did not load, reads it again on request, and says when an agent has no sign-in", async () => {
  const machines = { machines: [{ machine_id: "vps", name: "VPS 1", is_home: true, available: true }] };
  const card = { backend_key: "letta", installed: true, can_sign_in: false, readiness: readiness("unknown", "Unavailable."), available_models: [], diagnoses: [] };
  const answers: Record<string, unknown> = { "/api/machines": null, "/api/conversation/backends": null };
  vi.stubGlobal("fetch", async (path: string) => {
    const answer = answers[path.split("?")[0]!];
    return answer ? Response.json(answer) : Response.json({ detail: "Down" }, { status: 500 });
  });
  const app = mount(QueryClientProvider, { target: document.body, props: {
    client: new QueryClient(),
    children: createRawSnippet(() => ({ render: () => "<div></div>", setup: target => { mount(SignInSheetHost, { target }); } }))
  } });
  flushSync();
  const problem = () => document.querySelector("[data-backend-sign-in-problem]")?.textContent;
  const tryAgain = () => document.querySelector<HTMLButtonElement>("[data-backend-sign-in-try-again]");

  window.dispatchEvent(new CustomEvent(SIGN_IN_REQUEST_EVENT, { detail: { backendKey: "letta", machineId: null } }));
  flushSync();
  expect(document.querySelector("dialog")!.open).toBe(true);
  await expect.poll(problem).toBe("Regular Staff could not load your machines.");
  answers["/api/machines"] = machines;
  tryAgain()!.click();
  await expect.poll(problem).toBe("Regular Staff could not load the agents on VPS 1.");
  answers["/api/conversation/backends"] = { backends: [card] };
  tryAgain()!.click();
  await expect.poll(problem).toBe("Regular Staff cannot sign in to Letta. Sign in with its own tools on VPS 1, then send your message again.");
  expect(tryAgain()).toBeNull();
  await unmount(app);
  vi.unstubAllGlobals();
});
