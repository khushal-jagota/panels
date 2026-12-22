// @vitest-environment happy-dom
/** The real sheet component, removed from the page while a switch of account is under way.
 *
 * The ports are fakes, so no agent signs in or out. Timers run by hand.
 */

import { flushSync, mount, unmount } from "svelte";
import { expect, it } from "vitest";

import BackendSignInSheet from "../src/components/settings/BackendSignInSheet.svelte";
import type { SheetPorts } from "../src/lib/conversation/backendSignInSheet";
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
    machine: id => ({
      start: async () => { calls.push(`start ${id}`); return { sign_in: signIn(id) }; },
      read: async () => ({ sign_in: calls.includes(`start ${id}`) ? signIn(id) : null }),
      cancel: async () => { calls.push(`cancel ${id}`); return { sign_in: signIn(id) }; },
      submitReturnUrl: async () => ({ sign_in: signIn(id) })
    }),
    signOut: async (_key, id) => { calls.push(`sign out ${id}`); },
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
