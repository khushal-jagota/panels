import { expect, it } from "vitest";
import { agentRow } from "../src/lib/homeSetup/agentRow";
import type { BackendSnapshot } from "../src/lib/conversation/wire";
import type { DriverPresentation } from "../src/lib/drivers/contracts";

// Risk: a new person is stopped at the first page, because an agent that can answer looks signed
// out, or one that cannot answer looks ready.
const driver = { driver_kind: "one", label: "One" } as DriverPresentation;
const card = (facts: Partial<BackendSnapshot>) => ({
  installed: true, identity: null, available_models: [], diagnoses: [], can_sign_in: true, ...facts,
}) as unknown as BackendSnapshot;
const models = [{ model_id: "m" }] as BackendSnapshot["available_models"];
const login = (status: string, detail: string | null = null) => ({ status, detail }) as BackendSnapshot["identity"];

it.each([
  ["a warning beside a working model", card({ available_models: models, identity: login("authenticated"), diagnoses: ["Some levels are missing."] }), { state: "ready", problem: null }],
  ["an agent whose card names no account", card({ available_models: models }), { state: "ready", problem: null }],
  ["free models without a sign-in", card({ available_models: models, identity: login("unauthenticated") }), { state: "sign_in", problem: null }],
  ["a saved login that is not confirmed", card({ available_models: models, identity: login("unknown", "It expired.") }), { state: "sign_in", problem: null }],
  ["a sign-in without a usable model", card({ identity: login("authenticated"), diagnoses: ["No model."] }), { state: "cannot_answer", problem: "No model." }],
  ["no word about the sign-in, and no models", card({ diagnoses: ["Run its login."] }), { state: "sign_in", problem: "Run its login." }],
  ["a missing agent", card({ installed: false, can_install: true }), { state: "sign_in", problem: null }],
  ["an install that failed", card({ installed: false, can_install: true, install_failure: "The disk is full." }), { state: "install_failed", problem: "The disk is full." }],
])("%s", (_name, snapshot, row) => {
  expect(agentRow(snapshot, driver)).toEqual(row);
});
