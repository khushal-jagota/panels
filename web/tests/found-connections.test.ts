import { describe, expect, it } from "vitest";
import type { FoundConnectionView } from "../../server/connections/found_contracts";
import {
  canOfferConnect,
  foundDisplayName,
  foundReason,
  foundWhere,
  oldToolWarningForSkill,
} from "../src/lib/connections/found.svelte";

function sample(overrides: Partial<FoundConnectionView> = {}): FoundConnectionView {
  return {
    id: "id-1",
    machine_id: "m-1",
    computer: "MacBook Air",
    name: "linear",
    program: "Claude Code",
    host: "mcp.linear.app",
    kind: "remote",
    key_state: "in_file",
    revision: "rev-1",
    clean_address: "https://mcp.linear.app/mcp",
    projects: [],
    account: null,
    known_service: { service: "linear", name: "Linear" },
    copyable: true,
    is_github: false,
    ...overrides,
  };
}

describe("found connections helpers", () => {
  it("formats display names, project scope, and reasons clearly", () => {
    expect(foundDisplayName(sample())).toBe("Linear");
    expect(foundDisplayName(sample({ known_service: null, host: "tools.acme.example" }))).toBe(
      "tools.acme.example",
    );
    expect(foundWhere(sample({ projects: ["garden-site"] }))).toBe(
      "Claude Code, only in garden-site, MacBook Air",
    );
    expect(
      foundReason(sample({ copyable: false, key_state: "stays", known_service: null })),
    ).toBe("Its login stays in Claude Code, MacBook Air");
    expect(
      foundReason(sample({ copyable: false, key_state: "elsewhere", known_service: null })),
    ).toBe("Its key is not in the file, Claude Code, MacBook Air");
    expect(
      foundReason(
        sample({
          copyable: false,
          kind: "account_tool",
          account: "Claude",
          known_service: { service: "gmail", name: "Gmail" },
        }),
      ),
    ).toBe("In your Claude account, MacBook Air");
  });

  it("offers Connect only when a known service or clean remote address exists", () => {
    expect(canOfferConnect(sample({ copyable: true }))).toBe(false);
    expect(canOfferConnect(sample({ copyable: false, kind: "local", known_service: null, clean_address: null }))).toBe(false);
    expect(canOfferConnect(sample({ copyable: false, kind: "local", known_service: { service: "linear", name: "Linear" }, clean_address: null }))).toBe(true);
    expect(canOfferConnect(sample({ copyable: false, known_service: null, clean_address: "https://tools.acme.example/mcp" }))).toBe(true);
  });

  it("detects old MCP tool references in saved skills", () => {
    const connected = [{ service: "linear", name: "Linear" }];
    expect(
      oldToolWarningForSkill("List issues with `mcp__linear__list_issues`.", connected),
    ).toEqual({ name: "Linear" });
    expect(oldToolWarningForSkill("Use the Linear service directly.", connected)).toBeNull();
  });
});
