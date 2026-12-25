import { createQuery, type QueryClient } from "@tanstack/svelte-query";
import { queries } from "../queryCatalogue";
import type { Machine } from "./contracts";

export type KnownMachine = Pick<Machine, "machine_id" | "name" | "icon" | "color"> & { /** A computer that Panels makes for one task or one Manager. */ cloud?: true };
/** Where a person sends work that gets a computer of its own. The home makes the machine. */
export const CLOUD: KnownMachine = { machine_id: "cloud", name: "Cloud", icon: "cloud", color: "cyan", cloud: true };

/** Every machine that can hold work, with its name and look. All cloud computers look the same. */
export function readKnownMachines(enabled: () => boolean = () => true, client?: () => QueryClient) {
  const machines = createQuery(() => ({ ...queries.machines(), enabled: enabled() }), client);
  const computers = createQuery(() => ({ ...queries.cloudComputers(), enabled: enabled() }), client);
  const known = $derived<readonly KnownMachine[]>([
    ...(computers.data?.computers ?? []).map(({ machine_id }) => ({ ...CLOUD, machine_id })), ...(machines.data?.machines ?? [])]);
  return { get list() { return known; } };
}
