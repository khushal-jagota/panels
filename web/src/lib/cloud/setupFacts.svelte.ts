import { createQuery } from "@tanstack/svelte-query";
import { queries } from "../queryCatalogue";
import type { SetupFacts } from "./setupSteps";

/** Who is signed in for the cloud, kept current. `facts` is null until the home answered. */
export function readSetupFacts(enabled: () => boolean = () => true) {
  // A query tells no change of a field that nobody read yet, so these tell every change.
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: enabled(), notifyOnChangeProps: "all" as const }));
  const signIns = createQuery(() => ({ ...queries.agentSignIns(), enabled: enabled(), notifyOnChangeProps: "all" as const }));
  const drivers = createQuery(() => ({ ...queries.drivers(), notifyOnChangeProps: "all" as const }));
  // Not a $derived: one that builds on it missed the answers that came after `enabled` turned true.
  let facts = $state.raw<SetupFacts | null>(null);
  $effect.pre(() => {
    const [connected, signedIn, waits, agents] = [accounts.data, signIns.data, drivers.isPending, drivers.data];
    facts = connected && signedIn && !waits
      ? { accounts: connected.accounts, cloudAccounts: connected.cloud_accounts, signIns: signedIn.sign_ins, drivers: agents?.drivers } : null;
  });
  return {
    get facts() { return facts; },
    get error() { return accounts.error ?? signIns.error; },
    again() { void accounts.refetch(); void signIns.refetch(); },
  };
}
