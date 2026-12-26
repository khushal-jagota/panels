import type { AgentProgramSettings, MissingSandbox } from "../../../../server/agent_access/contracts";

export type { AgentProgramSettings } from "../../../../server/agent_access/contracts";

/** What a change does to the agents that work now. `late` of them could not take it at once. */
export function afterTheChange({ working, takes_change }: AgentProgramSettings, late = 0): string | null {
  if (working === 0) return null;
  const agents = working === 1 ? "1 agent works now." : `${working} agents work now.`;
  const waits = takes_change === "now" ? Math.min(late, working) : working;
  if (waits === 0) return `${agents} The new mode counts now.`;
  const one = waits === 1;
  return waits === working
    ? `${agents} ${one ? "It takes the new mode at its" : "They take the new mode at their"} next message.`
    : `${agents} ${waits} ${one ? "takes the new mode at its" : "take the new mode at their"} next message.`;
}
export function missingSandboxText({ computer, tools }: MissingSandbox): string {
  if (tools.length === 0) return `The system of ${computer} stops the sandbox, so there it asks before almost everything.`;
  const names = tools.join(" and ");
  return `${computer} has no ${names}, so there it asks before almost everything. Install ${names} for fewer questions.`;
}
/** The row while a choice is on its way. */
export function withMode(program: AgentProgramSettings, id: string | undefined): AgentProgramSettings {
  const mode = program.modes.find(mode => mode.id === id);
  return mode ? { ...program, mode: mode.id, detail: mode.detail } : program;
}
