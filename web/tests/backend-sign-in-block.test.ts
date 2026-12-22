/** Which sign-in state draws what in the sign-in sheet.
 *
 * The risk is the paste box showing in the wrong state. A server-side render proves which
 * state renders what; the session's ordering is proved by its own tests.
 */
import { describe, expect, it } from "vitest";
import { render } from "svelte/server";

import BackendSignInBlock from "../src/components/conversation/BackendSignInBlock.svelte";
import type { SignInPageState } from "../src/lib/conversation/backendSignInSession";
import type { BackendSignIn } from "../src/lib/conversation/wire";

function signIn(overrides: Partial<BackendSignIn>): BackendSignIn {
  return {
    session_id: "s1", state: "pending", verification_url: "https://auth.example.test/device",
    user_code: "ABCD-1234", started_at: "2026-11-17T00:00:00Z", deadline_at: "2026-11-17T00:10:00Z",
    detail: null, account_label: null, ...overrides
  };
}

function draw(state: SignInPageState): string {
  return render(BackendSignInBlock, { props: {
    backendKey: "codex", state, onOpenPage: () => {}, onCancel: () => {}, onSubmit: () => {}
  } }).body;
}

const idle: SignInPageState = { signIn: null, busy: false, error: null };

describe("the sign-in block", () => {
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
});
