import { canonicalShellHash } from "./shellRouting";
import { parseWorkspaceAddress, workspaceAddress, type WorkspaceAddress } from "./workspaceAddress";
import { parseSettingsPath } from "./settings/address";
import { isCalendarAddress } from "../components/calendar/address";

type DestinationName = "workspace" | "review" | "calendar" | "settings" | "preview" | "what-has-changed" | "unknown";
/** Pane keys never key the persistent shell. */
export type ShellDestination = {
  [Name in DestinationName]: { name: Name; params: Record<string, string>; key: string; hash: string; workspace?: WorkspaceAddress }
}[DestinationName];

export function parseShellDestination(incoming: string): ShellDestination {
  const hash = canonicalShellHash(incoming);
  const routeText = hash.replace(/^#/, "");
  const queryIndex = routeText.indexOf("?");
  const path = queryIndex >= 0 ? routeText.slice(0, queryIndex) : routeText;
  const query = queryIndex >= 0 ? routeText.slice(queryIndex) : "";
  const segments = path.split("/").filter(Boolean);
  const name = segments[0] || "workspace";
  const params: Record<string, string> = {};
  const unknown = (): ShellDestination => ({ name: "unknown", params: {}, key: "unknown", hash });
  const workspace = (address: WorkspaceAddress, target = hash): ShellDestination => ({ name: "workspace", params: {}, key: "workspace", workspace: address, hash: target });
  const redirect = (selection: WorkspaceAddress["selection"]): ShellDestination => workspace({ selection, openFile: null }, workspaceAddress(selection));
  if (!segments.length) return { name: "review", params: {}, key: "review", hash: "#/review" };
  if (name === "chief" || name === "day" && segments.length === 1) return redirect({ kind: "chief" });
  // The setup of a home stands over the page of The Boss.
  if (name === "setup") return redirect({ kind: "chief" });
  if (name === "board") return redirect({ kind: "none" });
  if (name === "ticket" && segments[1]) {
    let id = segments[1];
    try { id = decodeURIComponent(id); } catch {}
    return redirect({ kind: "ticket", id });
  }
  if (name === "workspace") {
    const address = parseWorkspaceAddress(hash);
    if (!address) return unknown();
    return workspace(address);
  }
  // One page, so it stays while its view, day or event in the address changes.
  if (name === "calendar") return isCalendarAddress(hash) ? { name, params, key: "calendar", hash } : unknown();
  if (name === "settings") {
    const place = parseSettingsPath(segments.slice(1));
    if (!place) return unknown();
    params.section = place.section;
    if (place.detail !== null) params.detail = place.detail;
    if (place.chosen) params.chosen = "true";
  } else if (!["review", "preview", "what-has-changed"].includes(name) || segments.length > 1) return unknown();
  // The tabs of Usage are one page, which keeps the period and the filter.
  // Review with a file open is still Review.
  const key = params.section === "usage" ? "settings/usage" : name === "review" ? "review" : `${segments.join("/")}${query}`;
  return { name: name as Exclude<DestinationName, "workspace" | "calendar">, params, key, hash };
}
