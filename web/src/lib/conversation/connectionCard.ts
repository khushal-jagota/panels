import type { ConnectionCardRowBody } from "./view/contracts";

/** One line that says what a connection card asked and what came of it. */
export function connectionCardLine({ card, state }: ConnectionCardRowBody): string {
  if (card.type === "permission_change")
    return state === "undone"
      ? `Permissions of ${card.service_name} changed back`
      : `Changed permissions of ${card.service_name}`;
  if (card.type === "sign_in") {
    if (state === "pending") return `${card.service_name} needs a sign-in`;
    return state === "connected"
      ? `${card.service_name} is connected`
      : `The sign-in for ${card.service_name} did not happen`;
  }
  const what =
    card.type === "script"
      ? `${card.service_name}: script ${card.script_name}`
      : `${card.service_name}: ${card.tool ?? "direct request"}`;
  switch (state) {
    case "pending":
      return `${what} waits for your permission`;
    case "declined":
      return `${what}: you said no`;
    case "canceled":
      return `${what} did not happen`;
    default:
      return what;
  }
}
