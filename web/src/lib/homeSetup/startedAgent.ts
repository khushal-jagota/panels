import type { WatchedAgent } from "./agentWatch.svelte";

const MOST_URGENT_FIRST = ["install_failed", "sign_in", "installing"];

/** The agents that the person started, and that can still become ready. A closed sheet starts nothing. */
export const onTheirWay = <T extends WatchedAgent>(agents: readonly T[], started: readonly string[]): T[] =>
  agents.filter(agent => started.includes(agent.key) && agent.state !== "ready" && (agent.card.installed || agent.state !== "sign_in"))
    .toSorted((a, b) => MOST_URGENT_FIRST.indexOf(a.state) - MOST_URGENT_FIRST.indexOf(b.state));
