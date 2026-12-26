// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import ConnectSheetWithQueryClient from "./fixtures/ConnectSheetWithQueryClient.svelte";
import { connectService } from "../src/lib/connections/connect";

afterEach(() => { vi.unstubAllGlobals(); });

// Risk: the person signs in with a different account, and the sheet says that the stopped one works again.
it("says which account came back", async () => {
  for (const [account_id, title, line] of [
    ["own", "Slack works again", "All your agents can use it."],
    ["new", "A different account is connected", "eve@example.com is connected now. sam@example.com still needs a sign-in."]
  ] as const) await comesBack(account_id, title, line);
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
