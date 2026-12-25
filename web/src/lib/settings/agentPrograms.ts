import { has_a_choice } from "../../../../server/shared/agentAccess";
import type { AgentProgramSettings, MissingSandbox, ProgramAccess } from "../../../../server/agent_access/contracts";

export { has_a_choice };
export type { AgentProgramSettings, ProgramAccess } from "../../../../server/agent_access/contracts";


/** What a change does to the agents that work now. `late` of them could not take it at once. */
export function afterTheChange({ access, working, takes_change }: AgentProgramSettings, late = 0): string | null {
  if (working === 0) return null;
  const agents = working === 1 ? "1 agent works now." : `${working} agents work now.`;
  const nextMessage = (count: number) => (count === 1 ? "at its next message" : "at their next message");
  const starts = (count: number) => (count === 1 ? "It starts" : "They start");
  const waits = takes_change === "now" ? Math.min(late, working) : 0;
  if (access === "full") {
    const taken = `${agents} Waiting permission questions get a yes.`;
    return waits === 0 ? taken : `${taken} ${waits} did not take the change yet, and ${waits === 1 ? "gets" : "get"} full access ${nextMessage(waits)}.`;
  }
  if (waits > 0) return `${agents} ${waits} did not take the change yet. ${starts(waits)} to ask ${nextMessage(waits)}.`;
  return `${agents} ${starts(working)} to ask ${takes_change === "now" ? "now" : nextMessage(working)}.`;
}
export function missingSandboxText({ computer, tools }: MissingSandbox): string {
  if (tools.length === 0) return `The system of ${computer} stops the sandbox, so there it asks before almost everything.`;
  const names = tools.join(" and ");
  return `${computer} has no ${names}, so there it asks before almost everything. Install ${names} for fewer questions.`;
}
/** An agent that asks first can give work to one of these programs. */
export function isMixed(programs: readonly AgentProgramSettings[]): boolean {
  const chosen = programs.filter(has_a_choice);
  const has = (access: ProgramAccess) => chosen.some(program => program.access === access);
  return has("ask_first") && has("full");
}
/** Also the programs that are not installed: their choice counts from their first start. */
export function allToAskFirst(programs: readonly AgentProgramSettings[]): Record<string, ProgramAccess> {
  const full = programs.filter(program => has_a_choice(program) && program.access === "full");
  return Object.fromEntries(full.map(({ program }) => [program, "ask_first"]));
}
