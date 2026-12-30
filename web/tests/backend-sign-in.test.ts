import { readiness } from "./support/backendReadiness";
import { describe, expect, it } from "vitest";

import {
  backendCanBeSignedIn,
  loginSummary,
  machineLogin,
  rowSignInActions,
  signInOutcome
} from "../src/lib/conversation/backendSignIn";
import type { BackendSignIn, BackendSnapshot } from "../src/lib/conversation/wire";

function snapshot(
  overrides: Partial<BackendSnapshot> & { identity?: BackendSnapshot["identity"] } = {}
): BackendSnapshot {
  return {
    backend_key: "codex",
    can_sign_in: true,
    installed: true,
    readiness: readiness("signed_out", "Sign in."),
    executable_path: "/usr/bin/codex",
    version: "0.163.0",
    identity: {
      status: "unauthenticated",
      account_label: null,
      detail: null
    },
    available_models: [],
    reasoning_effort_options: [],
    default_model_id: null,
    default_reasoning_effort: null,
    update_advisory: null,
    diagnoses: [],
    cached_usage: null,
    ...overrides
  } as unknown as BackendSnapshot;
}

function signIn(overrides: Partial<BackendSignIn> = {}): BackendSignIn {
  return {
    session_id: "s1",
    state: "pending",
    verification_url: "https://auth.openai.com/codex/device",
    user_code: "ABCD-1234",
    started_at: "2026-10-16T00:00:00+00:00",
    deadline_at: "2026-10-16T00:10:00+00:00",
    detail: null,
    account_label: null,
    ...overrides
  };
}

describe("backendCanBeSignedIn", () => {
  it("offers a sign-in where the card says Regular Staff can run one, whatever the backend's name", () => {
    expect(backendCanBeSignedIn(snapshot())).toBe(true);
    expect(backendCanBeSignedIn(snapshot({ backend_key: "scripted-agent" }))).toBe(true);
    expect(backendCanBeSignedIn(snapshot({ backend_key: "claude", can_sign_in: false }))).toBe(false);
    expect(backendCanBeSignedIn(snapshot({ can_sign_in: undefined }))).toBe(false);
  });

  it("offers nothing for a codex that is not installed, and offers a card that names no account", () => {
    expect(backendCanBeSignedIn(snapshot({ installed: false }))).toBe(false);
    expect(backendCanBeSignedIn(snapshot({ identity: null }))).toBe(true);
  });
});

describe("signInOutcome", () => {
  it("says nothing while a sign-in is pending, and names the account a confirmed one landed on", () => {
    expect(signInOutcome(signIn(), "Codex")).toBeNull();
    expect(signInOutcome(signIn({ state: "awaiting_return_url", user_code: null }), "Codex")).toBeNull();
    expect(
      signInOutcome(
        signIn({ state: "confirmed", account_label: "owner@example.com", user_code: null }),
        "Codex"
      )
    ).toBe("Signed in as owner@example.com.");
  });

  it("reports an unconfirmed sign-in as neither signed in nor failed", () => {
    const outcome = signInOutcome(
      signIn({
        state: "unconfirmed",
        detail: "Codex reported a sign-in, but the saved login still holds the credential it had before."
      }),
      "Codex"
    );

    expect(outcome).toContain("still holds the credential");
    expect(outcome).not.toContain("Signed in");
    // With no detail from the backend, plain words name it.
    expect(signInOutcome(signIn({ state: "unconfirmed" }), "Scripted Agent")).toBe(
      "Scripted Agent reported a sign-in and Regular Staff could not confirm a usable credential."
    );
  });

  it("reports an ended sign-in with the reason it was given", () => {
    expect(
      signInOutcome({
        ...signIn({ state: "ended" }),
        detail: "Panels stopped showing the code after its own time limit."
      }, "Codex")
    ).toBe("Panels stopped showing the code after its own time limit.");
  });
});

describe("who is signed in, across machines, and what a row offers", () => {
  const signedInAs = (account: string | null) =>
    snapshot({ readiness: readiness("signed_in"), identity: { status: "authenticated", account_label: account, detail: null } });
  const acp = (models: number) => snapshot({ readiness: readiness(), identity: null, available_models: Array(models).fill({}) } as never);

  it("says each state once, naming every machine in it", () => {
    expect(loginSummary([
      { name: "Studio server", available: true, snapshot: signedInAs("ana@work.example") },
      { name: "MacBook", available: true, snapshot: signedInAs("ana@work.example") },
      { name: "Mini", available: true, snapshot: snapshot() },
      { name: "Old laptop", available: false, snapshot: undefined },
      { name: "Pi", available: true, snapshot: undefined }
    ])).toBe("Signed in as ana@work.example on Studio server and MacBook. Signed out on Mini. Old laptop is away");
    expect(loginSummary([
      { name: "Mac", available: true, snapshot: signedInAs("og@example.org") },
      { name: "Mini", available: true, snapshot: signedInAs("new@example.org") }
    ], "og@example.org")).toBe("Signed in on Mac. Signed in as new@example.org on Mini");
    expect(machineLogin(snapshot({ readiness: readiness("unconfirmed") })).state).toBe("unconfirmed");
    const local = { ...acp(1), backend_key: "letta", can_sign_in: false };
    expect(backendCanBeSignedIn(local)).toBe(false);
    expect(loginSummary([
      { name: "Local", available: true, snapshot: local },
      { name: "Remote", available: true, snapshot: signedInAs("ana@example.test") }
    ])).toBe("Signed in as ana@example.test on Remote");
    expect([machineLogin(acp(1)).state, machineLogin(acp(0)).state]).toEqual(["unknown", "unknown"]);
  });

  it("offers Sign in on the signed-out machines only, and a menu while any machine is signed in", () => {
    const machines = [
      { machineId: "vps", available: true, snapshot: snapshot() },
      { machineId: "mac", available: true, snapshot: signedInAs("ana@home.example") },
      { machineId: "old", available: false, snapshot: snapshot() }
    ];
    const mixed = rowSignInActions(machines, true);
    expect([[...mixed.signIn], mixed.menu]).toEqual([["vps"], ["switch", "sign_out"]]);
    const allIn = rowSignInActions(machines.slice(1, 2), false);
    expect([allIn.signIn.size, allIn.menu, [...allIn.signedIn]]).toEqual([0, ["sign_in_again"], ["mac"]]);
    expect(rowSignInActions(machines.slice(0, 1), true).menu).toEqual([]);
    // A sign-out does not end a key in the machine's environment.
    const withKey = { machineId: "key", available: true, snapshot: snapshot({
      readiness: readiness("signed_in"), identity: { status: "authenticated", account_label: null, detail: "API key" }
    }) };
    expect(rowSignInActions([withKey], true).menu).toEqual(["sign_in_again"]);
    expect(rowSignInActions([withKey, machines[1]!], true).menu).toEqual(["switch", "sign_out"]);
  });
});
