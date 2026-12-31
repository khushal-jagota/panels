import { eitherName } from "../../../server/shared/renamedHeaders";
import { writable } from "svelte/store";
import { CONNECTION_PROBE_TIMEOUT_MS } from "./updates/config";

/** The new address of this page's own server after it moved, or null. */
export const movedAddress = writable<string | null>(null);

interface ServerLocation { server_id: string; move_number: number; server_url: string | null; state: "active" | "moved" }
let known: Pick<ServerLocation, "server_id" | "move_number"> | null = null;
let moved = false;

function locationOf(response: Response): ServerLocation | null {
  const header = eitherName(name => response.headers?.get(name), "x-regular-staff-server-location");
  if (!header) return null;
  try { return JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/"))) as ServerLocation; }
  catch { return null; }
}

/**
 * Read which server answered this page. The page cannot ask the new address itself, because a
 * browser hides the answer of another address. The old server checked it at the switch, so its
 * word counts if it is the server that this page came from. The person opens the address, and
 * nothing goes there before.
 */
export function noteServer(response: Response): void {
  if (known && !moved && response.status !== 503) return;
  // A redirect fetched this answer from another address.
  if (response.redirected) return;
  const location = locationOf(response);
  if (!location) return;
  if (location.state === "active") {
    known = location;
    if (moved) { moved = false; movedAddress.set(null); }
    return;
  }
  if (location.server_id !== known?.server_id || location.move_number < known.move_number) return;
  const address = location.server_url ?? "";
  if (!address.startsWith("https://") || !URL.canParse(address) || new URL(address).origin !== address) return;
  moved = true;
  movedAddress.set(address);
}

let asking = false;
/** The old server can restart at the switch, so the first question after a drop can get no answer. */
export async function askWhetherItMoved(): Promise<void> {
  if (moved || asking) return;
  asking = true;
  try {
    noteServer(await fetch("/api/server-link", { signal: AbortSignal.timeout(CONNECTION_PROBE_TIMEOUT_MS), cache: "no-store" }));
  } catch { /* The next attempt asks again. */ }
  finally { asking = false; }
}

/** Open the same place at the new address. A new tab, so what was not sent stays here to copy. */
export function openMovedServer(address: string): void {
  window.open(address + location.pathname + location.search + location.hash, "_blank", "noopener");
}
