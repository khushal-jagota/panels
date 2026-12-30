import type { ConnectionAccount } from "../../../../server/shared/connections";
import type {
  FoundConnectionsResponse,
  FoundConnectionView,
} from "../../../../server/connections/found_contracts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { errorMessage } from "../ui";

export async function readFoundConnections(
  machineId?: string | null,
  options: { setup?: boolean } = {},
): Promise<FoundConnectionsResponse> {
  const params = new URLSearchParams();
  if (machineId) params.set("machine_id", machineId);
  if (options.setup) params.set("setup", "1");
  const query = params.toString();
  return await fetchJson<FoundConnectionsResponse>(
    `/api/connections/found${query ? `?${query}` : ""}`,
  );
}

export async function copyFoundConnection(
  item: Pick<FoundConnectionView, "machine_id" | "id" | "revision">,
): Promise<ConnectionAccount> {
  return await mutateJson<ConnectionAccount>("/api/connections/found/copy", {
    method: "POST",
    body: {
      machine_id: item.machine_id,
      id: item.id,
      revision: item.revision,
    },
    limitMs: 60_000,
  });
}

export function isMissingEnvError(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const detail = (cause as { detail?: { code?: unknown } }).detail;
  return detail?.code === "missing_env";
}

export function foundDisplayName(item: FoundConnectionView): string {
  if (item.known_service) return item.known_service.name;
  if (item.kind === "remote" && item.host) return item.host;
  return item.name;
}

export function foundWhere(item: FoundConnectionView): string {
  const scope =
    item.projects.length === 1
      ? `${item.program}, only in ${item.projects[0]}`
      : item.projects.length > 1
        ? `${item.program}, only in ${item.projects.length} projects`
        : item.program;
  return `${scope}, ${item.computer}`;
}

export function foundReason(item: FoundConnectionView): string {
  if (item.kind === "account_tool" && item.account) {
    return `In your ${item.account} account, ${item.computer}`;
  }
  if (item.kind === "plugin_server") {
    return `Plugin in ${item.program}, ${item.computer}`;
  }
  if (item.is_github) {
    return `Sign in with GitHub in Connections, ${foundWhere(item)}`;
  }
  if (item.kind === "local") {
    return `Local program in ${foundWhere(item)}`;
  }
  if (item.key_state === "elsewhere") {
    return `Its key is not in the file, ${foundWhere(item)}`;
  }
  return `Its login stays in ${foundWhere(item)}`;
}

export function canOfferConnect(item: FoundConnectionView): boolean {
  if (item.copyable) return false;
  if (item.known_service) return true;
  return item.kind === "remote" && item.clean_address !== null;
}

/** Detect old MCP tool references (such as `mcp__linear__list_issues`) in a saved skill. */
export function oldToolWarningForSkill(
  text: string,
  services: readonly { service: string; name: string }[],
): { name: string } | null {
  const matches = text.matchAll(/\bmcp__([a-zA-Z0-9_-]+)__[a-zA-Z0-9_-]+\b/g);
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const match of matches) {
    const raw = match[1];
    if (!raw) continue;
    const norm = normalize(raw);
    for (const svc of services) {
      const s = normalize(svc.service);
      const n = normalize(svc.name);
      if (norm === s || norm === n || (s.length >= 4 && norm.endsWith(s)) || (n.length >= 4 && norm.endsWith(n))) {
        return { name: svc.name };
      }
    }
  }
  return null;
}

export class ConnectionChoice {
  readonly item: FoundConnectionView;
  picked = $state(false);
  copied = $state(false);
  needsPrompt = $state(false);
  problem = $state<string | null>(null);

  constructor(item: FoundConnectionView) {
    this.item = item;
  }

  get id(): string {
    return `${this.item.machine_id}:${this.item.id}`;
  }
  get name(): string {
    return foundDisplayName(this.item);
  }
  get copyable(): boolean {
    return this.item.copyable;
  }
  get connectable(): boolean {
    return canOfferConnect(this.item);
  }
  get selectable(): boolean {
    return this.copyable || this.connectable;
  }

  pick(on: boolean): void {
    this.picked = on;
  }

  async copy(): Promise<ConnectionAccount | null> {
    this.problem = null;
    this.needsPrompt = false;
    if (!this.item.copyable) {
      this.needsPrompt = true;
      return null;
    }
    try {
      const account = await copyFoundConnection(this.item);
      this.copied = true;
      return account;
    } catch (cause) {
      if (isMissingEnvError(cause)) {
        this.needsPrompt = true;
        return null;
      }
      this.problem = errorMessage(cause);
      return null;
    }
  }
}
