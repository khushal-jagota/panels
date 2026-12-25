// @vitest-environment happy-dom
/** The real sheet component, when it or its page goes away.
 *
 * The ports or the server's answers are fakes, so no agent signs in or out.
 */

import { readiness } from "./support/backendReadiness";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import BackendSignInSheet from "../src/components/settings/BackendSignInSheet.svelte";
import { createSheetPorts, type SheetPorts } from "../src/lib/conversation/backendSignInSheet";
import type { BackendSignIn, BackendSnapshot } from "../src/lib/conversation/wire";

const choice = (machineId: string, name: string) => ({
  machineId, name, available: true, snapshot: { backend_key: "claude", installed: true, can_sign_in: true } as BackendSnapshot
});

// Risk: the person leaves Settings with the browser's Back and then approves the first sign-in.
// The run goes on unseen, signs out the next machine and stops the staff there. Only the real
// component can show that its removal stops the run.
it("removing the sheet during a switch leaves the next machine signed in", async () => {
  const calls: string[] = [];
  const timers = new Map<number, () => void>();
  let armed = 0;
  let macApproved = false;
  const signIn = (id: string): BackendSignIn => ({
    session_id: `session-${id}`, state: id === "mac" && macApproved ? "confirmed" : "pending",
    verification_url: "https://auth.example.test/device", user_code: "ABCD-1234",
    started_at: "2026-12-22T00:00:00+00:00", deadline_at: "2026-12-22T00:15:00+00:00", detail: null, account_label: null
  });
  const ports: SheetPorts = {
    accountId: undefined,
    machine: id => ({
      start: async () => { calls.push(`start ${id}`); return { sign_in: signIn(id) }; },
      read: async () => ({ sign_in: calls.includes(`start ${id}`) ? signIn(id) : null }),
      cancel: async () => { calls.push(`cancel ${id}`); return { sign_in: signIn(id) }; },
      submitReturnUrl: async () => ({ sign_in: signIn(id) })
    }),
    signOut: async (_key, id) => { calls.push(`sign out ${id}`); },
    install: async () => {},
    reloadCards: async id => { calls.push(`reload ${id}`); },
    setTimer: run => { timers.set(++armed, run); return armed; },
    clearTimer: handle => { timers.delete(handle as number); }
  };
  const sheet = mount(BackendSignInSheet, { target: document.body, props: { ports } });
  flushSync();
  sheet.open({ key: "claude", label: "Claude Code" }, "switch", [choice("mac", "Studio Mac"), choice("vps", "VPS 1")]);
  flushSync();
  document.querySelector<HTMLButtonElement>("[data-backend-sign-in-sheet-start]")!.click();
  await expect.poll(() => timers.size).toBe(1);
  expect(calls).toEqual(["sign out mac", "start mac"]);

  await unmount(sheet);
  macApproved = true;
  for (const [handle, run] of [...timers]) { timers.delete(handle); run(); }
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(calls).toEqual(["sign out mac", "start mac", "cancel mac"]);
});

// Risk: a reload, a closed tab or a closed Mac window leaves the sign-in waiting for 15 minutes.
// The cancel must leave during the event itself and outlive its page. A page that can come back
// must keep its sign-in, and so must one that goes away because the person opened the sign-in
// page. The real request is used, because it decides whether the cancel leaves in time.
it("a page that goes away cancels its sign-in, but not one that can come back or that opened the sign-in page", async () => {
  const sent: Array<[string, string, boolean | undefined]> = [];
  let running: Record<string, unknown> | null = null;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    sent.push([init.method ?? "GET", path, init.keepalive]);
    if (init.method === "POST") running = { session_id: "s1", state: "pending", verification_url: "https://auth.example.test/device", user_code: "ABCD-1234" };
    return Response.json({ sign_in: running });
  });
  const sheet = mount(BackendSignInSheet, { target: document.body, props: { ports: createSheetPorts(async () => {}, undefined) } });
  flushSync();
  sheet.open({ key: "claude", label: "Claude Code" }, "sign_in", [choice("vps", "VPS 1")]);
  flushSync();
  document.querySelector<HTMLButtonElement>("[data-backend-sign-in-sheet-start]")!.click();
  await expect.poll(() => document.querySelector("[data-backend-sign-in-code]")?.textContent).toBe("ABCD-1234");
  const leaves = async (persisted: boolean) => {
    sent.length = 0;
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted }));
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    return sent.filter(([method]) => method === "DELETE");
  };

  expect(await leaves(true)).toEqual([]);
  const link = document.querySelector<HTMLAnchorElement>("[data-backend-sign-in-url]")!;
  link.addEventListener("click", event => event.preventDefault());
  link.click();
  expect(await leaves(false)).toEqual([]);
  window.dispatchEvent(new Event("focus"));
  expect(await leaves(false)).toEqual([["DELETE", "/api/conversation/backends/claude/sign-in/s1?machine_id=vps", true]]);
  sent.length = 0;
  await unmount(sheet);
  // The removed sheet sends its own cancel, which must not reach the real fetch.
  await expect.poll(() => sent.length).toBe(1);
  vi.unstubAllGlobals();
});

// Risk: the person closes the sheet while an agent installs, and a sign-in nobody sees starts
// after it, or the install is started a second time because no answer came.
it("a closed sheet starts no sign-in after the install, and a lost answer starts no second one", async () => {
  const asked: string[] = [];
  let answer!: (response: Response) => void;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input instanceof Request ? input.url : input), "http://home.test");
    asked.push(`${init?.method ?? "GET"} ${pathname}`);
    if (pathname.endsWith("/install")) return new Promise<Response>(resolve => { answer = resolve; });
    return json({ backends: [{ backend_key: "claude", installed: false, can_sign_in: true, can_install: true, readiness: readiness("unknown", "Unavailable."), available_models: [], diagnoses: [] }] });
  });
  const missing = { ...choice("vps", "VPS 1"), snapshot: { backend_key: "claude", installed: false, can_install: true, can_sign_in: true } as BackendSnapshot };
  const sheet = mount(BackendSignInSheet, { target: document.body, props: { ports: createSheetPorts(async id => { asked.push(`read again ${id}`); }, undefined) } });
  flushSync();
  sheet.open({ key: "claude", label: "Claude Code" }, "sign_in", [missing]);
  flushSync();
  const start = [...document.querySelectorAll<HTMLButtonElement>("[data-backend-sign-in-sheet-start]")].at(-1)!;
  start.click();
  await expect.poll(() => asked.length).toBe(1);
  flushSync();
  expect([...document.querySelectorAll("[data-step-status]")].at(-1)!.textContent).toContain("Installing…");
  [...document.querySelectorAll<HTMLButtonElement>("[data-backend-sign-in-sheet-close]")].at(-1)!.click();
  // The row behind the sheet reads the machine at once, so it shows the install that goes on.
  expect(asked).toEqual(["POST /api/conversation/backends/claude/install", "read again vps"]);
  answer(json({ detail: "The selected machine did not answer." }, 504));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(asked.filter(request => !request.startsWith("read again"))).toEqual(["POST /api/conversation/backends/claude/install"]);
  await unmount(sheet);
  vi.unstubAllGlobals();
});
