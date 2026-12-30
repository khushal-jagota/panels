<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { backendLabel } from "../../lib/drivers/presentation";
  import { backendCanBeInstalled, backendCanBeSignedIn } from "../../lib/conversation/backendSignIn";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import { SIGN_IN_REQUEST_EVENT, type SignInRequest } from "../../lib/conversation/signInRequest";
  import { accountCards } from "../../lib/conversation/accountCards";
  import { readBackends } from "../../lib/conversation/wire";
  import BackendSignInSheet, { type SheetReading } from "./BackendSignInSheet.svelte";

  // Read on a press only, from the cache when it is there, so the sheet costs nothing until used.
  const queryClient = useQueryClient();
  let sheet: BackendSignInSheet;
  let accountId = $state<string | undefined>();
  const ports = $derived(createSheetPorts(async id => { await readBackends(true, id).catch(() => undefined); }, accountId));

  /** The one machine to sign in, or why nobody can sign in there. `again` reads the machines
   *  afresh, because what the last press read did not do. */
  async function read(request: SignInRequest, label: string, again: boolean): Promise<SheetReading> {
    const machines = await (again ? queryClient.fetchQuery(queries.machines()) : queryClient.ensureQueryData(queries.machines()))
      .then(data => data.body.machines, () => null);
    if (machines === null) return { problem: "Regular Staff could not load your machines.", canTryAgain: true };
    const machine = machines.find(item => request.machineId === null ? item.is_home : item.machine_id === request.machineId);
    if (machine === undefined) return { problem: "This conversation's machine is no longer in Regular Staff.", canTryAgain: false };
    if (!machine.available) return { problem: `${machine.name} is away. You can sign in when it is back.`, canTryAgain: true };
    const cards = await readBackends(false, machine.machine_id).catch(() => null);
    if (cards === null) return { problem: `Regular Staff could not load the agents on ${machine.name}.`, canTryAgain: true };
    const snapshot = accountCards(cards).find(card => card.account_id === (accountId ?? request.backendKey));
    if (!snapshot || (!snapshot.installed && !backendCanBeInstalled(snapshot))) return { problem: `${label} is not installed on ${machine.name}.`, canTryAgain: true };
    if (snapshot.installed && !backendCanBeSignedIn(snapshot)) return {
      problem: `Regular Staff cannot sign in to ${snapshot.machine_agent_name ?? label}. Sign in with its own tools on ${machine.name}, then send your message again.`,
      canTryAgain: false
    };
    return { choice: { machineId: machine.machine_id, name: machine.name, available: true, snapshot } };
  }

  function open(request: SignInRequest): void {
    // Only the agent's name comes from this list. The conversation behind the press shows it too.
    accountId = request.accountId === request.backendKey ? undefined : request.accountId;
    const accounts = queryClient.getQueryData(queries.agentAccounts().queryKey)?.body.accounts.filter(account => account.program === request.backendKey) ?? [];
    const name = accounts.length > 1 ? accounts.find(account => account.account_id === (accountId ?? request.backendKey))?.name : undefined;
    const label = [backendLabel(request.backendKey, queryClient.getQueryData(queries.drivers().queryKey)?.drivers), name].filter(Boolean).join(" ");
    sheet.openAfterReading({ key: request.backendKey, label }, again => read(request, label, again));
  }

  $effect(() => {
    const listener = (event: Event) => open((event as CustomEvent<SignInRequest>).detail);
    window.addEventListener(SIGN_IN_REQUEST_EVENT, listener);
    return () => window.removeEventListener(SIGN_IN_REQUEST_EVENT, listener);
  });
</script>

<BackendSignInSheet bind:this={sheet} {ports} />
