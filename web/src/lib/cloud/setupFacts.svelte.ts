import { createQuery } from "@tanstack/svelte-query";
import { queries } from "../queryCatalogue";
import type { SetupFacts } from "./setupSteps";

/** Who is signed in for the cloud, kept current. `facts` is null until the home answered. */
export function readSetupFacts(enabled: () => boolean = () => true) {
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: enabled() }));
  const signIns = createQuery(() => ({ ...queries.agentSignIns(), enabled: enabled() }));
  const drivers = createQuery(() => queries.drivers());
  const facts = $derived<SetupFacts | null>(accounts.data && signIns.data && !drivers.isPending
    ? { accounts: accounts.data.accounts, signIns: signIns.data.sign_ins, drivers: drivers.data?.drivers } : null);
  return {
    get facts() { return facts; },
    get error() { return accounts.error ?? signIns.error; },
    again() { void accounts.refetch(); void signIns.refetch(); },
  };
}
