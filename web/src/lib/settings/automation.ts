import type { ScheduleGroup, Timing } from "../../../../server/schedules/contracts";
import type { WatchGroup, WatchSummary } from "../../../../server/watches/contracts";
import { cadence } from "../../../../server/schedules/logic/display";
import { every, moment } from "../../../../server/watches/logic/display";

export interface AutomationGroup extends ScheduleGroup { scripts: WatchGroup["scripts"] }

/** One section for each Manager, with its scripts and its schedules. The Boss comes first. */
export function automationGroups(schedules: readonly ScheduleGroup[], watches: readonly WatchGroup[]): AutomationGroup[] {
  const groups = new Map<string, AutomationGroup>();
  for (const group of schedules) groups.set(group.manager_id, { ...group, scripts: [] });
  for (const { manager, manager_id, scripts } of watches) {
    const group = groups.get(manager_id);
    if (group) group.scripts = scripts;
    else groups.set(manager_id, { manager, manager_id, schedules: [], scripts });
  }
  return [...groups.values()].sort((a, b) => Number(b.manager_id === "chief") - Number(a.manager_id === "chief"));
}

export function scheduleTime(timing: Timing): string {
  const frequency = "once" in timing.repeat ? timing.repeat.once + " at " + timing.times[0] : cadence(timing);
  const place = timing.zone.split("/").at(-1)?.replaceAll("_", " ");
  return frequency + ", " + place;
}

export function scriptSummary(script: WatchSummary, now: number, zone: string): string {
  const frequency = script.timing ? scheduleTime(script.timing) : every(script.every_seconds).replace(/^e/, "E");
  const parts = [frequency + "."];
  if (script.completed_at != null) parts.push("Done.");
  if (!script.broken) {
    if (script.on && script.waits_until != null && script.waits_until > now) {
      parts.push("Waiting until " + moment(script.waits_until, now, zone) + ".");
    } else if (script.last_good_at == null) parts.push("No checks yet.");
    else if (script.news_at !== script.last_good_at) parts.push("Nothing new.");
    else if (script.news === "ticket") parts.push("Started a Worker.");
    else {
      const agent = { chief: "The Boss", manager: "the Manager", ticket: "the Worker" }[script.owner];
      parts.push((script.news === "held" ? "Told " : "Woke ") + agent + ".");
    }
  }
  return parts.join(" ");
}

export function scriptPrice(script: WatchSummary): string {
  const cost = script.usage?.cost_usd;
  if (cost != null && cost > 0) {
    const cents = cost * 100;
    return cents < 0.001 ? "<0.001¢" : "~" + Number(cents.toFixed(3)) + "¢";
  }
  return "";
}

export function scriptUsage(usage: WatchSummary["usage"]): string | null {
  if (!usage) return null;
  if (!usage.calls) return "No model call.";
  return [usage.calls === 1 ? "1 call" : usage.calls + " calls", ...usage.models, usage.account ?? "Home account"].join(", ") + (usage.cost_usd == null ? ". Price unknown." : ".");
}
