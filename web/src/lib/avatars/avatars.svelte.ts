import type { Avatar, AvatarColour } from "../../../../server/managers/logic/avatar";
import type { AvatarsResponse, AvatarEntry } from "../../../../server/managers/contracts";
import { mutateJsonAndWaitForScreen } from "../mutate";

export type AvatarOwner = { kind: "chief" } | { kind: "manager"; id: string };
export const ownerKey = (owner: AvatarOwner) => owner.kind === "chief" ? "chief" : owner.id;

type Look = Pick<AvatarEntry, "avatar" | "colour">;
const drafts = $state<Record<string, Look>>({});

export function setDraft(owner: AvatarOwner, look: Look) { drafts[ownerKey(owner)] = look; }
export function clearDraft(owner: AvatarOwner) { delete drafts[ownerKey(owner)]; }

export function savedEntry(data: AvatarsResponse | undefined, owner: AvatarOwner): AvatarEntry | null {
  if (!data) return null;
  return owner.kind === "chief" ? data.chief : data.managers.find((entry) => entry.id === owner.id) ?? null;
}
export function shownAvatar(data: AvatarsResponse | undefined, owner: AvatarOwner): Look | null {
  const entry = savedEntry(data, owner);
  if (!entry) return null;
  return drafts[ownerKey(owner)] ?? entry;
}

/**
 * A null manager id means the Chief, not an unassigned Ticket, including Tickets with a project.
 */
export function seamColourOf(managerId: string | null, data: AvatarsResponse | undefined) {
  return shownAvatar(data, managerId === null ? { kind: "chief" } : { kind: "manager", id: managerId })?.colour ?? null;
}

export const sameAvatar = (a: Avatar, b: Avatar) => a.character === b.character && a.eyes === b.eyes;

/** The draft stays on screen until the read shows the saved avatar, so nothing flashes back. */
export async function saveAvatar(owner: AvatarOwner, avatar: Avatar, colour: AvatarColour, entry: AvatarEntry): Promise<void> {
  const body = { avatar: sameAvatar(avatar, entry.avatar_default) ? null : avatar, colour: colour === entry.colour_default ? null : colour };
  if (owner.kind === "chief")
    await mutateJsonAndWaitForScreen("/api/workers/chief-of-staff/avatar", { method: "PUT", body });
  else
    await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(owner.id)}`, { method: "PATCH", body });
}

/** The Boss has another look than the one he came with. Then the live one sits in the office. */
export function bossLooksDifferent(data: AvatarsResponse | undefined): boolean {
  const saved = savedEntry(data, { kind: "chief" }), look = shownAvatar(data, { kind: "chief" });
  return !!saved && !!look && !(sameAvatar(look.avatar, saved.avatar_default) && look.colour === saved.colour_default);
}
