import { senderName } from "../../../server/shared/identity";

/** A sender's name on a screen. Agents read the same person as "User". */
export function senderOnScreen(label: string): string {
  const name = senderName(label);
  return name === "User" ? "You" : name;
}
