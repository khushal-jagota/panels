import { expect, it } from "vitest";
import { attemptProblem, disconnectQuestion } from "../src/lib/connections/connect";

// Risk: a person ends the logins of their own terminals and does not know it, or reads it about another service.
it("asks about every machine only for a login from a GitHub code", () => {
  expect(disconnectQuestion({ service: "github", auth_type: "short_code" })).toBe("Disconnect GitHub on every machine? This can also sign out gh in your own terminals.");
  for (const [service, auth_type] of [["github", "api_key"], ["gmail", "oauth2"]] as const)
    expect(disconnectQuestion({ service, auth_type })).toBe("Disconnect for every agent?");
});

// Risk: the sheet drops the reason of the home, so an old code reads like a fault.
it("shows why a code stopped", () => {
  expect(attemptProblem({ state: "timed_out", message: "The code ran out." })).toBe("The code ran out.");
  expect(attemptProblem({ state: "not_approved" })).toBe("You did not approve. Nothing changed.");
});
