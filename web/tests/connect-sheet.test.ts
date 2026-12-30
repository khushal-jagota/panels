// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import ConnectSheetWithQueryClient from "./fixtures/ConnectSheetWithQueryClient.svelte";
import { attemptProblem, connectService, disconnectQuestion } from "../src/lib/connections/connect";

afterEach(() => { vi.unstubAllGlobals(); });

// Risk: the person cannot follow the steps to the end, or the sheet shows a step without its address or its boxes.
// Risk: the person signs in with a different account, and the sheet says that the stopped one works again.
it("leads through the steps of the home, and says which account came back", async () => {
  await leadsToTheSignIn();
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
  // Risk: a lost computer goes on with a disconnected key, and the person does not hear it.
  expect(disconnectQuestion({ service: "gmail", auth_type: "api_key", disconnect_note: "Mac 1 is away." })).toBe("Disconnect for every agent? Mac 1 is away.");
}, 15_000);

async function comesBack(account_id: string, title: string, line: string): Promise<void> {
  const answers: Record<string, unknown> = {
    "/api/connections/services/slack/setup": { service: "slack", key_ways: [], client_fields: [], return_address: "", steps: [], setup_problem: null, saved_setups: [] },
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

async function leadsToTheSignIn(): Promise<void> {
  const step = { page: null, copy: null, after_copy: null, fields: false, help: null };
  const field = { key: "clientId", label: "Client ID", input_type: "text", required: true, secret: false, placeholder: null, description: null };
  const setup = { service: "gmail", key_ways: [], client_fields: [field], return_address: "https://home.example/back", saved_setups: [], setup_problem: null, steps: [
    { ...step, text: "Press **Open**.", page: { label: "Open Google", address: "https://service.example/" }, help: "Wrong account?" },
    { ...step, text: "Paste this:", copy: "https://home.example/back", after_copy: "Leave **that** empty." },
    { ...step, text: "Copy to here.", fields: true },
    { ...step, text: "Sign in." }
  ] };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(setup), { status: 200, headers: { "content-type": "application/json" } })));
  const sheet = mount(ConnectSheetWithQueryClient, { target: document.body });
  flushSync();
  connectService({ service: "gmail", name: "Gmail" });
  const shown = () => document.querySelector("[data-connect-sheet] .step");
  const last = () => [...document.querySelectorAll<HTMLButtonElement>("[data-connect-sheet] .between button")].at(-1)!;
  await expect.poll(() => shown()?.querySelector("p")?.textContent).toBe("Press Open.");
  expect(shown()!.querySelector("b")!.textContent).toBe("Open");
  expect(shown()!.querySelector("a")!.href).toBe("https://service.example/");
  expect(shown()!.textContent).toContain("Wrong account?");
  last().click();
  await expect.poll(() => shown()?.textContent).toContain("https://home.example/back");
  expect(shown()!.textContent).toContain("Leave that empty.");
  last().click();
  await expect.poll(() => shown()?.querySelector("input")).toBeTruthy();
  expect(last().disabled).toBe(true);
  const input = shown()!.querySelector("input")!;
  input.value = "invented-id";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await expect.poll(() => last().disabled).toBe(false);
  last().click();
  await expect.poll(() => last().textContent).toBe("Sign in with Google");
  expect(last().disabled).toBe(false);
  await unmount(sheet);
}
