import { render } from "svelte/server";
import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
import { expect, it } from "vitest";
import AgentProgramList from "../src/components/settings/AgentProgramList.svelte";
import { queries } from "../src/lib/queryCatalogue";
import { afterTheChange, allToAskFirst, type AgentProgramSettings } from "../src/lib/settings/agentPrograms";

const program = (values: Partial<AgentProgramSettings>): AgentProgramSettings => ({
  program: "codex", label: "Codex", choice: "ask", access: "full", without_full_access: "Asks before it leaves its folder.",
  installed: true, working: 0, takes_change: "now", missing_sandbox: [], ...values
});
function list(programs: AgentProgramSettings[]): string {
  const client = new QueryClient();
  client.setQueryData(queries.agentAccess().queryKey, { body: { programs }, epoch: null, revision: null, decodedBytes: 0 });
  const withQueries = ((renderer: never, props: never) => {
    setQueryClientContext(client);
    return AgentProgramList(renderer, props);
  }) as unknown as typeof AgentProgramList;
  return render(withQueries).body.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ");
}
const missing = { computer: "Build host", tools: ["bubblewrap", "socat"], install_command: "get them" };

// Risk: the page promises a question that a program cannot ask, or hides a computer that asks for everything.
it("shows what each program can do, and names the computer that has no sandbox only while the program asks", () => {
  const body = list([
    program({ program: "claude", label: "Claude Code", access: "ask_first", missing_sandbox: [missing] }),
    program({ missing_sandbox: [{ ...missing, computer: "Quiet host" }] }),
    program({ program: "skips", label: "Skips", choice: "skip", access: "ask_first" }),
    program({ program: "fixed", label: "Fixed", choice: "always_full", without_full_access: "It cannot ask." }),
    program({ program: "absent", label: "Absent", installed: false, access: "ask_first" })
  ]);
  expect(body).toContain("Build host has no bubblewrap and socat, so there it asks before almost everything. Install bubblewrap and socat for fewer questions.");
  expect(body.match(/Copy install command/g)).toHaveLength(1);
  expect(body).not.toContain("Quiet host");
  expect(body).toMatch(/aria-label="Skips"[^>]*><button[^>]*aria-pressed="true"[^>]*>Skip</);
  expect(body).toContain("It cannot ask.");
  expect(body).toContain("Always full access");
  expect(body).toMatch(/Not installed<\/span><span[^>]*>1 program</);
  expect(body).not.toContain("Absent");
  expect(body).toContain("Set all to Ask first");
  // A program that is not installed, or has no choice, makes no mixed list.
  expect(list([program({}), program({ program: "absent", installed: false, access: "ask_first" }), program({ program: "fixed", choice: "always_asks", access: "ask_first" })])).not.toContain("Set all to Ask first");
});


// Risk: a program that a person installs later starts with full access, although they set all to ask first.
it("sets every program with a choice to ask first, installed or not, and says when that reaches the agents", () => {
  expect(allToAskFirst([
    program({}), program({ program: "absent", installed: false }), program({ program: "skips", choice: "skip" }),
    program({ program: "asks", access: "ask_first" }), program({ program: "fixed", choice: "always_full" })
  ])).toEqual({ codex: "ask_first", absent: "ask_first", skips: "ask_first" });
  expect(afterTheChange(program({ access: "ask_first" }))).toBeNull();
  expect(afterTheChange(program({ access: "ask_first", working: 3 }))).toBe("3 agents work now. They start to ask now.");
  expect(afterTheChange(program({ access: "ask_first", working: 1, takes_change: "next_message" }))).toBe("1 agent works now. It starts to ask at its next message.");
  expect(afterTheChange(program({ working: 2 }))).toBe("2 agents work now. Waiting permission questions get a yes.");
  expect(afterTheChange(program({ access: "ask_first", working: 3 }), 1)).toBe("3 agents work now. 1 did not take the change yet. It starts to ask at its next message.");
});
