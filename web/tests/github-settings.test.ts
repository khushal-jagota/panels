import { expect, it } from "vitest";
import { findRepositories, githubOwnerAndName, githubQuery, machineConnection } from "../src/lib/github/github";

it("says each machine's connection with its one action, and never asks a machine again by itself", () => {
  const status = { git_installed: true, gh_installed: true, state: "not_connected" as const, account: null };
  const facts = { available: true, status, reading: false, error: null, othersConnected: false };
  expect(machineConnection(facts)).toEqual({ text: "Not connected", action: "connect" });
  expect(machineConnection({ ...facts, othersConnected: true }).text).toBe("Not connected. Staff there cannot open private code.");
  expect(machineConnection({ ...facts, status: { ...status, git_installed: false } }).action).toBe("check_again");
  expect(machineConnection({ ...facts, status: { ...status, state: "connected", account: "mira" } }))
    .toEqual({ text: "Connected as mira", action: "sign_out" });
  expect(machineConnection({ ...facts, status: { ...status, state: "unknown" } }).action).toBe("check_again");
  expect(machineConnection({ ...facts, status: null, error: "Update machine code before you connect GitHub." }))
    .toEqual({ text: "Update machine code before you connect GitHub.", action: "check_again" });
  const connected = { ...facts, status: { ...status, state: "connected" as const, account: "mira" } };
  expect(machineConnection({ ...connected, reading: true }).action).toBe("sign_out");
  expect(machineConnection({ ...connected, error: "The selected machine did not answer." }).action).toBe("check_again");
  expect(machineConnection({ ...facts, reading: true }).text).toBe("Checking…");
  expect(machineConnection({ ...facts, reading: true, status: { ...status, gh_installed: false, installing_gh: true } }).text).toBe("Installing GitHub's tool…");
  expect(machineConnection({ ...facts, status: { ...status, gh_installed: false, gh_install_failure: "The disk is full." } }))
    .toEqual({ text: "The last install failed. The disk is full.", action: "connect" });
  expect(machineConnection({ ...facts, available: false })).toEqual({ text: "Away", action: null });

  // A read of a machine is a change on the server, so following changes would never end.
  expect(githubQuery("mac").meta).toEqual({ followsChangeStream: false });
  expect(["https://github.com/a/b.git", "git@github.com:a/b", "https://git.example/a/b", null].map(githubOwnerAndName)).toEqual(["a/b", "a/b", null, null]);
  const code = ["acorn-books/shop", "mira/recipes"].map(full_name => ({ full_name, default_branch: "main", project_id: null }));
  expect(findRepositories(code, " Books sh").map(item => item.full_name)).toEqual(["acorn-books/shop"]);
});
