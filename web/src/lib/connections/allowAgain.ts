import type { ConnectedMac, ConnectionAccount, MacRight } from "../../../../server/shared/connections";
import { visit } from "../pageMove/visit";
import { settingsHref } from "../settings/address";

/* Every word about a Mac that must allow Regular Staff again stands here. */
export const ALLOW_AGAIN = {
  title: "Allow again on this Mac",
  note: "Regular Staff has a new name on this Mac. macOS sees it as a new app, so it needs your permission again. Do this on the Mac.",
  action: "Allow again",
  unsure: "Regular Staff does not know which of these you allowed before. Allow what you need, then press Done.",
  away: (name: string) => `${name} is asleep or away. Wake it first.`,
  lastLook: "Allowed at the last look",
  opened: (name: string) => `Look at ${name} now.`,
  folders: {
    button: "Open settings",
    waits: "Agents cannot work in this folder until then.",
    help: "Turn on the folder for Regular Staff under Files and Folders.",
  },
};
export const RIGHTS: Record<MacRight, { label: string; button: string; waits: string; help: string; action: "automation" | "disk" | "contacts" }> = {
  sending: { label: "Send messages", button: "Allow sending", action: "automation",
    waits: "Replies wait until then.", help: "Choose Allow, or turn on Messages for Regular Staff Messages Helper under Automation." },
  disk: { label: "Read messages", button: "Open settings", action: "disk",
    waits: "New messages do not arrive until then.", help: "Turn on Regular Staff Messages Helper under Full Disk Access." },
  contacts: { label: "Contact names", button: "Allow names", action: "contacts",
    waits: "Numbers and addresses stand in place of names until then.", help: "Choose Allow, or turn on Regular Staff Messages Helper under Contacts." },
};
export const CLOSED = "Open Messages on the Mac, so that macOS can say if this is allowed.";

/** The card above Review. Null when this Mac waits for nothing. */
export function stoppedMac(mac: ConnectedMac | undefined): { title: string; line: string; state: string } | null {
  const rights = mac?.allow_again?.rights ?? [];
  const lost = (right: MacRight) => rights.some(item => item.right === right && item.state !== "allowed");
  const [send, read] = [lost("sending"), lost("disk")];
  if (send || read) return { title: "iMessage stopped", state: "Stopped",
    line: send && read ? "Your agents cannot use it" : send ? "Your agents cannot send messages" : "Your agents cannot read messages" };
  return lost("contacts") ? { title: "iMessage lost its names", state: "No names", line: "Your agents see only numbers" } : null;
}
export const openMac = (account: ConnectionAccount): void => visit(settingsHref("machines", account.mac!.machine_id));
