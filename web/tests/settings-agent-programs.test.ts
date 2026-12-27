import { render } from "svelte/server";
import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
import { expect, it } from "vitest";
import AgentProgramList from "../src/components/settings/AgentProgramList.svelte";
import { queries } from "../src/lib/queryCatalogue";
import { afterTheChange, type AgentProgramSettings } from "../src/lib/settings/agentPrograms";

const modes: AgentProgramSettings["modes"] = [
  { id: "asks", label: "Manual", detail: "Asks before each change.", acts: "asks", needs_sandbox: true },
  { id: "checks", label: "Auto", detail: "Its own check decides.", acts: "asks" },
  { id: "free", label: "Bypass", detail: "No questions.", acts: "free" }
];
const program = (values: Partial<AgentProgramSettings>): AgentProgramSettings => ({
  program: "codex", label: "Codex", modes, mode: "free", detail: "No questions.",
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
it("shows the modes of each program, and names the computer that has no sandbox only for a mode that needs it", () => {
  const quiet = [{ ...missing, computer: "Quiet host" }];
  const body = list([
    program({ program: "claude", label: "Claude Code", mode: "asks", detail: "Asks before each change.", missing_sandbox: [missing] }),
    program({ missing_sandbox: quiet }),
    program({ program: "checks", label: "Checks", mode: "checks", missing_sandbox: quiet }),
    program({ program: "later", label: "Later", mode: null, detail: null }),
    program({ program: "fixed", label: "Fixed", modes: [], mode: null, detail: "It cannot ask." }),
    program({ program: "absent", label: "Absent", installed: false })
  ]);
  expect(body).toContain("Claude Code's own sandbox is not set up on Build host, so it asks before almost everything there.");
  expect(body.match(/Copy install command/g)).toHaveLength(1);
  expect(body).not.toContain("Quiet host");
  for (const label of ["Claude Code: Manual", "Codex: Bypass", "Checks: Auto", "Later: Another mode"]) expect(body).toContain(`aria-label="${label}"`);
  expect(body).toContain("It cannot ask.");
  expect(body.match(/No modes/g)).toHaveLength(1);
  expect(body).toMatch(/Not installed<\/span><span[^>]*>1 program</);
  expect(body).not.toContain("Absent");
});

// Risk: a person thinks that a change holds an agent now, but it counts only after the agent finishes its work.
it("says when a new mode reaches the agents that work", () => {
  expect(afterTheChange(program({}))).toBeNull();
  expect(afterTheChange(program({ working: 3 }))).toBe("3 agents are at work. The new mode counts now.");
  expect(afterTheChange(program({ working: 1, takes_change: "next_message" }))).toBe("1 agent is at work. It takes the new mode after it finishes what it does now.");
  expect(afterTheChange(program({ working: 3 }), 1)).toBe("3 agents are at work. 1 takes the new mode after it finishes what it does now.");
});
