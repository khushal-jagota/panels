import type { AgentProgramSettings, MissingSandbox, ProgramAccess } from "../../../../server/agent_access/contracts";

export type { AgentProgramSettings, ProgramAccess } from "../../../../server/agent_access/contracts";

export const hasAChoice = ({ choice }: AgentProgramSettings): boolean => choice === "ask" || choice === "skip";

/** What a change does to the agents that work now. */
export function afterTheChange({ access, working, takes_change }: AgentProgramSettings): string | null {
  if (working === 0) return null;
  const agents = working === 1 ? "1 agent works now." : `${working} agents work now.`;
  if (access === "full") return `${agents} Waiting questions got your yes.`;
  const start = working === 1 ? "It starts" : "They start";
  const message = working === 1 ? "at its next message" : "at their next message";
  return `${agents} ${start} to ask ${takes_change === "now" ? "now" : message}.`;
}
export function missingSandboxText({ computer, tools }: MissingSandbox): string {
  if (tools.length === 0) return `The system of ${computer} stops the sandbox, so there it asks before almost everything.`;
  const names = tools.join(" and ");
  return `${computer} has no ${names}, so there it asks before almost everything. Install ${names} for fewer questions.`;
}
/** An agent that asks first can give work to one of these programs. */
export function isMixed(programs: readonly AgentProgramSettings[]): boolean {
  const chosen = programs.filter(hasAChoice);
  const has = (access: ProgramAccess) => chosen.some(program => program.access === access);
  return has("ask_first") && has("full");
}
/** Also the programs that are not installed: their choice counts from their first start. */
export function allToAskFirst(programs: readonly AgentProgramSettings[]): Record<string, ProgramAccess> {
  const full = programs.filter(program => hasAChoice(program) && program.access === "full");
  return Object.fromEntries(full.map(({ program }) => [program, "ask_first"]));
}
