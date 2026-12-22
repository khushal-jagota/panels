/** Which sign-in state draws what on Settings → VPS backends.
 *
 * The risks are the paste box showing in the wrong state, and the block appearing for an
 * account that already works, which would change how a signed-in Codex looks. A server-side
 * render proves which state renders what; the session's ordering is proved by its own tests.
 */
import { describe, expect, it } from "vitest";
import { render } from "svelte/server";

import BackendGuidedSignIn from "../src/components/conversation/BackendGuidedSignIn.svelte";
import BackendSignInBlock from "../src/components/conversation/BackendSignInBlock.svelte";
import { backendNeedsGuidedSignIn } from "../src/lib/conversation/backendSignIn";
import type { SignInPageState } from "../src/lib/conversation/backendSignInSession";
import type { BackendSignIn, BackendSnapshot } from "../src/lib/conversation/wire";

function snapshot(status: "authenticated" | "unauthenticated" | "unknown", detail: string | null = null): BackendSnapshot {
  return {
    backend_key: "codex", can_sign_in: true, installed: true, executable_path: null, version: null,
    identity: { status, account_label: null, detail, login_command: null },
    available_models: [], reasoning_effort_options: [], cached_usage: null, update_advisory: null,
    diagnoses: []
  };
}

function signIn(overrides: Partial<BackendSignIn>): BackendSignIn {
  return {
    session_id: "s1", state: "pending", verification_url: "https://auth.example.test/device",
    user_code: "ABCD-1234", started_at: "2026-11-17T00:00:00Z", deadline_at: "2026-11-17T00:10:00Z",
    detail: null, account_label: null, ...overrides
  };
}

function draw(state: SignInPageState): string {
  return render(BackendSignInBlock, { props: {
    label: "Scripted Agent", backendKey: "scripted-agent", state, onCancel: () => {}, onSubmit: () => {}
  } }).body;
}

const idle: SignInPageState = { signIn: null, busy: false, error: null };

describe("the sign-in block", () => {
  it("draws nothing with no sign-in running", () => {
    expect(draw(idle)).not.toContain("data-backend-sign-in");
  });

  it("shows the code large with Copy, and the page as a button, while a device sign-in is pending", () => {
    const body = draw({ ...idle, signIn: signIn({}) });
    expect(body).toMatch(/<a[^>]*href="https:\/\/auth\.example\.test\/device"[^>]*>(?:<!---->)?Open sign-in page/);
    expect(body).toContain("ABCD-1234");
    expect(body).toContain("data-backend-sign-in-copy");
    expect(body).toContain("data-backend-sign-in-cancel");
    expect(body).not.toContain("data-backend-sign-in-return-url");
    expect(body).not.toContain("time limit");
  });

  it("shows the paste box only while the sign-in waits for the return address", () => {
    const body = draw({ ...idle, signIn: signIn({ state: "awaiting_return_url", user_code: null }) });
    expect(body).toContain("data-backend-sign-in-return-url");
    expect(body).toContain("Return address");
    expect(body).toMatch(/<input[^>]*type="url"[^>]*required/);
    expect(body).toContain("Open sign-in page");
    expect(body).toContain("data-backend-sign-in-submit");
    expect(body).toContain("data-backend-sign-in-cancel");
    expect(body).not.toContain("ABCD-1234");
  });

  it("keeps the paste box and shows the server's sentence after a refused submit", () => {
    const body = draw({
      busy: false, error: "that sign-in is not the one in force any more",
      signIn: signIn({ state: "awaiting_return_url", user_code: null })
    });
    expect(body).toContain("data-backend-sign-in-return-url");
    expect(body).toContain("that sign-in is not the one in force any more");
  });

  it("reports a settled sign-in that could not be confirmed, naming the backend", () => {
    const body = draw({ ...idle, signIn: signIn({ state: "unconfirmed", user_code: null }) });
    expect(body).toContain("Scripted Agent reported a sign-in and Regular Staff could not confirm a usable credential.");
    expect(body).not.toContain("data-backend-sign-in-code");
  });
});

describe("guided sign-in", () => {
  it("guides a signed-out backend that Panels cannot sign in, and shows its command to copy", () => {
    const claude = { ...snapshot("unauthenticated"), backend_key: "claude", can_sign_in: false,
      identity: { status: "unauthenticated", account_label: null, detail: null, login_command: "claude auth login" } } as BackendSnapshot;
    expect(backendNeedsGuidedSignIn(claude)).toBe(true);
    expect(backendNeedsGuidedSignIn(snapshot("unauthenticated"))).toBe(false);
    const body = render(BackendGuidedSignIn, { props: {
      label: "Claude", machineName: "Mac 1", command: "claude auth login", checking: false, onCheck: () => {}
    } }).body;
    expect(body).toContain("claude auth login");
    expect(body).toContain("Mac 1");
    expect(body).toContain("data-backend-guided-check");
  });
});
