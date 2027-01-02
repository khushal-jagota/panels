import { canonicalShellHash } from "./shellRouting";
import { parseWorkspaceAddress, workspaceAddress, type WorkspaceAddress } from "./workspaceAddress";
import { parseSettingsPath } from "./settings/address";
import { read_address, type ThingAddress, type ThingKind } from "../../../server/shared/thing_address";

type OtherName = "workspace" | "review" | "settings" | "preview" | "what-has-changed" | "docs" | "unknown";
/** Pane keys never key the persistent shell. */
export type ShellDestination = {
  [Name in OtherName]: { name: Name; params: Record<string, string>; key: string; hash: string; workspace?: WorkspaceAddress }
}[OtherName] | { name: "thing"; params: Record<string, string>; key: string; hash: string; workspace?: undefined; thing: ThingAddress & { kind: ThingKind } };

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
  // All pages with one label. A label is a setting, and no thing.
  if (name === "docs" && segments[1] === "label" && segments.length === 3) {
    try { params.label = decodeURIComponent(segments[2]!); } catch { return unknown(); }
    return { name, params, key: segments.join("/"), hash };
  }
  const thing = read_address(hash);
  // Another part of the same thing keeps the page.
  if (thing) return { name: "thing", params: {}, key: `thing/${thing.kind}/${thing.id}`, hash, thing };
  if (name === "settings") {
    const place = parseSettingsPath(segments.slice(1));
    if (!place) return unknown();
    params.section = place.section;
    if (place.detail !== null) params.detail = place.detail;
    if (place.chosen) params.chosen = "true";
  } else if (!["review", "preview", "what-has-changed", "docs"].includes(name) || segments.length > 1) return unknown();
  // The tabs of Usage are one page, which keeps the period and the filter.
  // Review with a file open is still Review.
  const key = params.section === "usage" ? "settings/usage" : name === "review" ? "review" : `${segments.join("/")}${query}`;
  return { name: name as Exclude<OtherName, "workspace">, params, key, hash };
}
