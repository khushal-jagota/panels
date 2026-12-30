import { settingsHref } from "../settings/address";
import { chooseInSidebar, phonePlace } from "../pageMove/travel.svelte";
import { visit } from "../pageMove/visit";
import type { SidebarCard } from "../sidebarCards";
import type { UpdateStatus } from "./contracts";

export const programResults = settingsHref("devices", "agent-programs");
const seen = $state({ key: "" });

export function agentProgramCard(status?: UpdateStatus): SidebarCard | null {
  const machines = status?.agent_programs;
  if (!machines?.length || !status?.attempt) return null;
  const programs = machines.flatMap(machine => machine.programs);
  const attention = programs.filter(p => p.retry_id || p.state === "manual");
  const changed = programs.filter(p => p.state === "updated");
  const busy = machines.some(m => m.state === "checking");
  const waiting = machines.some(m => m.state !== "done");
  if (!programs.length && !waiting) return null;
  const key = [status.attempt.attempt_id, busy, waiting, ...attention.map(p => p.retry_id ?? p.name)].join("/");
  if (seen.key === key) return null;
  try { if (localStorage.getItem("updates.programs.seen") === key) return null; } catch { /* Memory only. */ }
  const close = () => {
    seen.key = key;
    try { localStorage.setItem("updates.programs.seen", key); } catch { /* Memory only. */ }
  };
  return {
    id: "agent-programs", kind: attention.length ? "problem" : "news", size: "medium", picture: "update",
    title: attention.length ? "Check agent programs" : busy ? "Checking agent programs" : "Agent programs",
    line: attention.length ? attention.map(p => p.name).join(", ") :
      busy ? "Work continues." : waiting ? "More computers will follow." :
      changed.length ? changed.length === 1 ? changed[0].name + " updated." : changed.length + " programs updated." : "No programs changed.",
    action: "See results", close,
    press: () => {
      close();
      if (phonePlace.on) chooseInSidebar(programResults);
      else visit(programResults);
    },
  };
}
