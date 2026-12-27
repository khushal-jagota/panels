import { CHIEF_LABEL } from "../../../../../server/shared/identity.ts";
import type { MachineRemovalView } from "../../../../../server/machines/contracts";
import { loginNames } from "./worksAlone";

type Destination = MachineRemovalView["destinations"][number];
export type GoneLine = { lead: string; rest: string };

const OLD_SERVER = "The old copy of Regular Staff on this machine, with its backups, goes too.";
const list = (names: readonly string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;

/** What Remove says, and what a person must know before "This machine is gone". */
export function machineRemovalText(machine: MachineRemovalView, destination: Destination | null): { remove: string; gone: GoneLine[] } {
  const { name, work } = machine;
  const tickets = work.filter(item => item.kind === "ticket");
  const agents = work.filter(item => item.kind === "manager" || item.kind === "chief");
  const schedules = work.filter(item => item.kind === "schedule");
  const parts = [
    ...(tickets.length ? [count(tickets.length, "open task")] : []),
    ...(agents.some(item => item.kind === "manager") ? [count(agents.filter(item => item.kind === "manager").length, "Manager")] : []),
    ...(agents.some(item => item.kind === "chief") ? [CHIEF_LABEL] : []),
    ...(schedules.length ? [count(schedules.length, "schedule")] : [])
  ];
  const remove = machine.is_home ? "Your Regular Staff lives here, so this machine cannot be removed."
    : !machine.joined ? "Nobody finished adding this machine. Its join command stops working."
    : work.length ? `${name} still has ${list(parts)}. Move this work to another machine first.`
    : [`Regular Staff stops on ${name} and removes what it put there. Your own files, the agents and their sign-ins, and Tailscale stay.`,
      ...(machine.had_server ? [OLD_SERVER] : []), "You can add this machine again."].join(" ");

  const target = destination?.name ?? "another machine";
  const lost = agents.filter(item => item.home === "machine").map(item => item.title);
  const waiting = agents.filter(item => item.home === "server").map(item => item.title);
  const cannotRun = destination?.cannot_run ?? [];
  const gone: GoneLine[] = [
    ...(tickets.length ? [{ lead: `${count(tickets.length, "open task")} ${tickets.length === 1 ? "starts" : "start"} new on ${target}`,
      rest: `: ${tickets.map(item => item.title).join(", ")}. ${tickets.length === 1 ? "It starts from its" : "Each starts from its"} pushed branch, if Regular Staff can tell which one is the last.` }] : []),
    ...(schedules.length ? [{ lead: `${count(schedules.length, "schedule")} ${schedules.length === 1 ? "goes" : "go"} to ${target}`, rest: `: ${schedules.map(item => item.title).join(", ")}.` }] : []),
    { lead: `All work that ${name} did not push is lost.`, rest: " Files that Regular Staff already shows stay." },
    ...(lost.length ? [{ lead: lost.length === 1 ? `The home of ${lost[0]} was only on ${name} and is lost` : `The homes of ${list(lost)} were only on ${name} and are lost`,
      rest: `: notes, rules, logs, ideas and scripts. ${lost.length === 1 ? "This agent starts with a new home." : "These agents start with new homes."}` }] : []),
    ...(waiting.length ? [{ lead: waiting.length === 1 ? `The home of ${waiting[0]} did not reach ${name} yet.` : `The homes of ${list(waiting)} did not reach ${name} yet.`,
      rest: ` ${waiting.length === 1 ? "It goes" : "They go"} to ${target} complete.` }] : []),
    ...(cannotRun.length ? [{ lead: `${target} does not have the agent for ${list(cannotRun)}.`, rest: ` This work waits until you install the agent there or move it again.` }] : []),
    ...(machine.logins.length ? [{ lead: `${name} still has a copy of these logins`,
      rest: `: ${loginNames(machine.logins)}. If somebody else can have ${name}, end them at each service.` }] : []),
    { lead: `If ${name} still runs somewhere`, rest: `, its agents can go on until it reaches Regular Staff again. Then it stops them and removes Regular Staff${machine.had_server ? ", also its old copy with its backups" : ""}. Work and homes that are only there stay on it, and the Machines page tells you.` }
  ];
  return { remove, gone };
}
