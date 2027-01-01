import type { OldCopyView } from "../../../../server/connections/found_contracts";
import { mutateJson } from "../mutate";

const words = (names: readonly string[]) => new Intl.ListFormat("en-US").format(names);

export const switchOldCopies = (service: string, on: boolean): Promise<unknown> =>
  mutateJson(`/api/connections/old-copies/${encodeURIComponent(service)}`, { method: "PUT", body: { on } });

/** The person can switch it off or remove it. A program that only refuses the calls needs neither. */
export const oldCopyIsOn = ({ on, off, refused, tools_refused, stays }: OldCopyView): boolean =>
  stays.length > 0 || (on && [...off, ...refused, ...tools_refused].length > 0);

export function oldCopyWords({ on, off, refused, tools_refused, stays, in_a_run }: OldCopyView) {
  const switched = [...new Set([...off, ...refused, ...tools_refused])];
  const only_tools = tools_refused.length === switched.length;
  const works = `It still works when you use ${switched.length > 1 ? "these programs" : switched[0]} yourself.`;
  const notes: string[] = [];
  if (!on) {
    if (off.length && refused.length) notes.push(`${words(refused)} still ${refused.length > 1 ? "start" : "starts"} it, but your staff cannot use it.`);
    if (tools_refused.length && !only_tools) notes.push(`In ${words(tools_refused)}, your staff cannot use its tools, but they can still read documents that it offers.`);
    if (in_a_run) notes.push("An agent that works now can have it until its next start.");
  }
  return {
    label: switched.length ? `Old copy in ${words(switched)}` : null,
    description: on ? "It does not follow these permissions."
      : only_tools ? `Your staff cannot use its tools. They can still read documents that it offers. ${works}`
      : `Your staff ${off.length ? "do not use it" : "cannot use it"}. ${works}`,
    notes,
    stays: !stays.length ? null
      : stays.length > 1 ? `${words(stays)} still use their old copies. Remove them there.`
      : `${stays[0]} still uses its old copy. Remove it there.`,
  };
}
