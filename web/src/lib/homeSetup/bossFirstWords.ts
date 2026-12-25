import type { FirstTask } from "../../../../server/home_setup/contracts";

/** What The Boss says before he has a conversation. Null: his task goes out now. */
export function bossFirstWords(task: FirstTask, agent: string, didNotInstall: boolean): string | null {
  if (task.waits_for === "agent") {
    if (task.text !== null) return `${didNotInstall ? `${agent} did not install. ` : ""}I start it when ${agent} is ready.`;
    return task.any_agent_is_ready ? `${agent} is not ready.` : "No agent is ready.";
  }
  if (task.waits_for === "code") return task.text !== null ? "Coding needs GitHub for this." : "I am ready. Coding needs GitHub to reach your code.";
  return task.text === null ? "I am ready. What do you want done?" : null;
}
