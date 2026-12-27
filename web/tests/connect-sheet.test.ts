// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import ConnectSheetWithQueryClient from "./fixtures/ConnectSheetWithQueryClient.svelte";
import { attemptProblem, connectService, disconnectQuestion } from "../src/lib/connections/connect";

afterEach(() => { vi.unstubAllGlobals(); });

// Risk: the person signs in with a different account, and the sheet says that the stopped one works again.
it("says which account came back", async () => {
  for (const [account_id, title, line] of [
    ["own", "Slack works again", "All your agents can use it."],
    ["new", "A different account is connected", "eve@example.com is connected now. sam@example.com still needs a sign-in."]
  ] as const) await comesBack(account_id, title, line);
  // Risk: an old code reads like a fault, because the sheet drops the reason of the home.
  expect(attemptProblem({ state: "timed_out", message: "The code ran out." })).toBe("The code ran out.");
  // Risk: a person ends the logins of their own terminals and does not know it, or reads it about another service.
  expect(disconnectQuestion({ service: "github", auth_type: "short_code" })).toBe("Disconnect GitHub on every machine? This can also sign out gh in your own terminals.");
  for (const [service, auth_type] of [["github", "api_key"], ["gmail", "oauth2"]] as const)
    expect(disconnectQuestion({ service, auth_type })).toBe("Disconnect for every agent?");
}, 15_000);

async function comesBack(account_id: string, title: string, line: string): Promise<void> {
  const answers: Record<string, unknown> = {
    "/api/connections/services/slack/setup": { service: "slack", key_ways: [], client_fields: [], return_address: "", saved_setups: [] },
    "/api/connections/sign-ins": { attempt_id: "a1", sign_in_url: "https://service.example", expires_at: 1e12 },
    "/api/connections/sign-ins/a1": { attempt_id: "a1", state: "connected", account_id },
    "/api/connections": { accounts: [{ account_id: "own", name: "sam@example.com" }, { account_id: "new", name: "eve@example.com" }], cloud_accounts: [] }
  };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } })));
  vi.stubGlobal("open", () => null);
  const sheet = mount(ConnectSheetWithQueryClient, { target: document.body });
  flushSync();
  connectService({ service: "slack", name: "Slack", account: { account_id: "own", name: "sam@example.com", auth_type: "oauth2" } });
  const primary = () => document.querySelector<HTMLButtonElement>("[data-connect-sheet] .form button");
  await expect.poll(() => primary()?.textContent).toBe("Sign in with Slack");
  primary()!.click();
  await expect.poll(() => document.querySelector("[data-connect-sheet] h2")?.textContent, { timeout: 5000 }).toBe(title);
  await expect.poll(() => document.querySelector("[data-connect-sheet] .hero > span:last-child")?.textContent).toBe(line);
  await unmount(sheet);
}
