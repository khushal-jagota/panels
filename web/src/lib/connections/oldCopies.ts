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
  const still_starts = [...new Set([...refused, ...tools_refused])];
  const yourself = `It still works when you use ${words(switched)} yourself.`;
  const notes: string[] = [];
  if (!on && off.length && still_starts.length)
    notes.push(`${words(still_starts)} still ${still_starts.length > 1 ? "start" : "starts"} it, but your staff cannot use its tools.`);
  if (!on && tools_refused.length)
    notes.push(`Your staff can still read documents that it offers in ${words(tools_refused)}.`);
  if (!on && in_a_run) notes.push("An agent that works now can have it until its next start.");
  return {
    label: switched.length ? `Old copy in ${words(switched)}` : null,
    description: on ? "It does not follow these permissions."
      : off.length ? `Your staff do not use it. ${yourself}`
      : `Your staff cannot use ${tools_refused.length ? "its tools" : "it"}. ${yourself}`,
    notes,
    stays: !stays.length ? null
      : stays.length > 1 ? `${words(stays)} still use their old copies. Remove them there.`
      : `${stays[0]} still uses its old copy. Remove it there.`,
  };
}
