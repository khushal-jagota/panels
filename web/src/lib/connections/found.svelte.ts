import type { ConnectionAccount } from "../../../../server/shared/connections";
import type {
  FoundConnectionsResponse,
  FoundConnectionView,
  WaitingReadNotice,
} from "../../../../server/connections/found_contracts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { connectService } from "./connect";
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

type CopyRefusal = { code?: string; mcp_address?: string; header_name?: string };
const ASKS_THE_PERSON = new Set(["missing_env", "key_elsewhere", "needs_sign_in"]);
export const copyRefusal = (cause: unknown): CopyRefusal =>
  ((cause as { detail?: CopyRefusal } | null)?.detail ?? {});
/** True when a sign-in or a key from the person can still connect it. */
export const asksThePerson = (cause: unknown): boolean => ASKS_THE_PERSON.has(copyRefusal(cause).code ?? "");

export function foundDisplayName(item: FoundConnectionView): string {
  if (item.known_service) return item.known_service.name;
  if (item.kind === "remote" && item.host) return item.host;
  return item.name;
}

/** Opens our own connection for a server that cannot come as it is. */
export function connectFound(item: FoundConnectionView, onconnected: () => void, refusal: CopyRefusal = {}): void {
  const found = { machine_id: item.machine_id, id: item.id };
  const way = refusal.code === "missing_env" || refusal.code === "key_elsewhere" ? "key" : "sign_in";
  if (item.known_service) {
    connectService({
      service: item.known_service.service,
      name: item.known_service.name,
      found,
      onconnected,
      ...(way === "key" ? { initialWay: way } : {}),
    });
    return;
  }
  const why = refusal.code === "missing_env" ? `Its key is not set on ${item.computer}. ` : "";
  const note = refusal.mcp_address
    ? why
    : `${why}Its address can hold a key, so it stays in the file. Paste the full address from ${item.program}.`;
  connectService({
    service: null,
    found,
    onconnected,
    keyOptional: !refusal.mcp_address,
    name: foundDisplayName(item),
    mcpAddress: refusal.mcp_address ?? `https://${item.host}/`,
    initialWay: way,
    ...(refusal.header_name && way === "key" ? { headerName: refusal.header_name } : {}),
    ...(note ? { note } : {}),
  });
}

const words = (names: readonly string[]) => new Intl.ListFormat("en-US").format(names);

function foundPrograms(item: FoundConnectionView): string {
  const { projects } = item;
  const place = projects.length === 0 ? "" : `, only in ${projects.length === 1 ? projects[0] : `${projects.length} projects`}`;
  return words(item.programs) + place;
}
export const foundWhere = (item: FoundConnectionView): string =>
  `${foundPrograms(item)}, ${words(item.computers)}`;

/** Rows with one name also say what tells them apart, first their name in the file of the person. */
export function foundNames(items: readonly FoundConnectionView[]): (item: FoundConnectionView) => string {
  const rows = items.filter((item) => item.kind !== "account_tool");
  const names = new Map(items.map((item) => [item, foundDisplayName(item)]));
  for (const more of [(item: FoundConnectionView) => item.name, (item: FoundConnectionView) => words(item.computers), foundPrograms]) {
    const taken = rows.map((item) => names.get(item));
    const same = rows.filter((item) => taken.filter((name) => name === names.get(item)).length > 1);
    for (const item of same) {
      const name = names.get(item)!;
      if (more(item).toLowerCase() !== name.toLowerCase()) names.set(item, `${name}, ${more(item)}`);
    }
  }
  return (item) => names.get(item) ?? foundDisplayName(item);
}

export const waitingText = ({ program, folder, computer }: WaitingReadNotice): string =>
  folder
    ? `${computer} still waits for the folder ${folder} of ${program}. It can show a question on its screen.`
    : `${computer} still waits for the MCP file of ${program}.`;

export function foundReason(item: FoundConnectionView): string {
  if (item.kind === "account_tool")
    return `In your ${item.account} account, only for agents on ${words(item.programs)}`;
  if (item.kind === "plugin_server") return `Comes with a plugin of ${foundWhere(item)}`;
  if (item.is_github) return `You sign in at GitHub. ${foundWhere(item)}`;
  if (item.kind === "local") return `Runs only on ${words(item.computers)}, for ${foundPrograms(item)}`;
  if (item.key_state === "elsewhere") return `Its key is not in the file of ${foundWhere(item)}`;
  return `Its login stays in ${foundWhere(item)}`;
}

/** What "Bring" asks of the person for this one. */
export function foundInSetup(item: FoundConnectionView): string {
  const start = item.copyable
    ? item.key_state === "none"
      ? "It has no key."
      : "Its key comes too."
    : item.key_state === "elsewhere" && item.kind === "remote" && !item.is_github
      ? "You paste its key."
      : "You sign in once.";
  return `${start} ${foundPrograms(item)}`;
}

export function canOfferConnect(item: FoundConnectionView): boolean {
  if (item.copyable) return false;
  if (item.known_service) return true;
  return item.kind === "remote" && item.host !== null;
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
      if (
        norm === s ||
        norm === n ||
        (s.length >= 4 && norm.endsWith(s)) ||
        (n.length >= 4 && norm.endsWith(n))
      ) {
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
  private refusal = $state.raw<CopyRefusal>({});
  problem = $state<string | null>(null);

  readonly name: string;

  constructor(item: FoundConnectionView, name = foundDisplayName(item)) {
    this.item = item;
    this.name = name;
  }

  get id(): string {
    return `${this.item.machine_id}:${this.item.id}`;
  }
  get copyable(): boolean {
    return this.item.copyable;
  }
  get connectable(): boolean {
    return canOfferConnect(this.item);
  }
  get selectable(): boolean {
    return !this.item.connected && (this.copyable || this.connectable);
  }

  pick(on: boolean): void {
    this.picked = on;
  }

  async copy(): Promise<ConnectionAccount | null> {
    this.problem = null;
    this.needsPrompt = false;
    this.refusal = {};
    if (this.item.known_service && !this.item.copyable) {
      this.needsPrompt = true;
      return null;
    }
    try {
      const account = await copyFoundConnection(this.item);
      this.copied = true;
      return account;
    } catch (cause) {
      if (asksThePerson(cause)) {
        this.refusal = copyRefusal(cause);
        this.needsPrompt = true;
      } else this.problem = errorMessage(cause);
      return null;
    }
  }

  /** The word on the button of a connection that waits for the person. */
  get asks(): string {
    return ["missing_env", "key_elsewhere"].includes(this.refusal.code ?? "") ? "Paste its key" : "Sign in";
  }
  /** Our own connection to a listed service also counts if its sign-in ended after the sheet closed. */
  isConnected(accounts: readonly ConnectionAccount[]): boolean {
    const service = this.item.known_service?.service;
    return service !== undefined && accounts.some((account) => account.service === service);
  }
  connect(): void {
    connectFound(this.item, () => { this.copied = true; }, this.refusal);
  }
}
