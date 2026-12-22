<script lang="ts">
  /** The setup that a new home opens in. docs/home-setup.md says how a home knows that it is new. */
  import { useQueryClient } from "@tanstack/svelte-query";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import type { HomeSetup } from "../../../../server/home_setup/contracts";
  import Office from "../office/Office.svelte";
  import ChooseAgents from "./ChooseAgents.svelte";

  const client = useQueryClient();

  async function finish(backendKey: string): Promise<void> {
    await mutateJson("/api/home-setup/agent", { method: "PUT", body: { backend_key: backendKey } });
    const setup = await mutateJson<HomeSetup>("/api/home-setup/finish", { method: "POST", body: {} });
    window.location.hash = "#/workspace/chief-of-staff";
    client.setQueryData(queries.homeSetup().queryKey, setup);
  }

  /** Another device can finish the setup while this page stays open. */
  function readAgain(): void {
    if (document.visibilityState === "visible") void client.refetchQueries({ queryKey: queries.homeSetup().queryKey });
  }
</script>

<svelte:window onfocus={readAgain} />
<svelte:document onvisibilitychange={readAgain} />

<Office page={() => document.querySelector(".board-workspace-right")}>
  <ChooseAgents onchosen={finish} />
</Office>
