<script lang="ts">
  /* The app's one sign-in sheet for a Sign in pressed outside Settings: a failed turn whose
   * agent is signed out. It opens on that conversation's backend with only its machine ticked.
   * The person stays where they are, and sends again once it is done. */
  import { useQueryClient } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { backendLabel } from "../../lib/drivers/presentation";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import { SIGN_IN_REQUEST_EVENT, type SignInRequest } from "../../lib/conversation/signInRequest";
  import { readBackends } from "../../lib/conversation/wire";
  import type { Machine } from "../../lib/machines/contracts";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import BackendSignInSheet, { type SheetChoice } from "./BackendSignInSheet.svelte";

  // Read on a press only, from the cache when it is there, so the sheet costs nothing until used.
  const queryClient = useQueryClient();
  let sheet: BackendSignInSheet;
  // A machine's cards are read again after its login changed, so its model list follows.
  const ports = createSheetPorts(async id => { await readBackends(true, id).catch(() => undefined); });

  async function open(request: SignInRequest): Promise<void> {
    const [machines, drivers] = await Promise.all([
      queryClient.ensureQueryData(queries.machines()).then(data => data.body.machines).catch((): Machine[] => []),
      queryClient.ensureQueryData(queries.drivers()).then(data => data.drivers).catch((): DriverPresentation[] => [])
    ]);
    const machine = machines.find(item => request.machineId === null ? item.is_home : item.machine_id === request.machineId);
    if (machine === undefined) return;
    const snapshot = await readBackends(false, machine.machine_id)
      .then(cards => cards.find(card => card.backend_key === request.backendKey))
      .catch(() => undefined);
    const choices: SheetChoice[] = snapshot?.installed && snapshot.can_sign_in === true
      ? [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }]
      : [];
    const label = backendLabel(request.backendKey, drivers);
    sheet.open({ key: request.backendKey, label }, "sign_in", choices, new Set([machine.machine_id]));
  }

  $effect(() => {
    const listener = (event: Event) => void open((event as CustomEvent<SignInRequest>).detail);
    window.addEventListener(SIGN_IN_REQUEST_EVENT, listener);
    return () => window.removeEventListener(SIGN_IN_REQUEST_EVENT, listener);
  });
</script>

<BackendSignInSheet bind:this={sheet} {ports} />
