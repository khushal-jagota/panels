import { type QueryClient } from "@tanstack/svelte-query";
import { createQuery } from "../createQuery";
import { queries } from "../queryCatalogue";
import type { Machine } from "./contracts";

export type KnownMachine = Pick<Machine, "machine_id" | "name" | "icon" | "color"> & { /** A computer that Regular Staff makes for one task or one Manager. */ cloud?: true };
/** Where a person sends work that gets a computer of its own. The home makes the machine. */
export const CLOUD: KnownMachine = { machine_id: "cloud", name: "Cloud", icon: "cloud", color: "cyan", cloud: true };

/** Every machine that can hold work, with its name and look. All cloud computers look the same. */
export function readKnownMachines(enabled: () => boolean = () => true, client?: () => QueryClient) {
  // Some screens read the list late, behind a condition. A query tells no change of a field that nobody read yet.
  const machines = createQuery(() => ({ ...queries.machines(), enabled: enabled(), notifyOnChangeProps: "all" as const }), client);
  const computers = createQuery(() => ({ ...queries.cloudComputers(), enabled: enabled(), notifyOnChangeProps: "all" as const }), client);
  const known = $derived<readonly KnownMachine[]>([
    ...(computers.data?.computers ?? []).map(({ machine_id }) => ({ ...CLOUD, machine_id })), ...(machines.data?.machines ?? [])]);
  return {
    get list() { return known; },
    /** False until the home answered, and while its switch for the cloud is off. */
    get cloudIsOn() { return computers.data?.on === true; },
  };
}
