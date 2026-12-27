import type { ScheduleGroup } from "../../../../server/schedules/contracts";
import type { WatchGroup } from "../../../../server/watches/contracts";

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
