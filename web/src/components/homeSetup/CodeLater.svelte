<script lang="ts">
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import { bossLooksDifferent } from "../../lib/avatars/avatars.svelte";
  import { codeLater } from "../../lib/homeSetup/codeLater.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import Office from "../office/Office.svelte";
  import ConnectGitHub from "./ConnectGitHub.svelte";

  const client = useQueryClient();
  const avatars = createQuery(() => queries.avatars());
  async function done(): Promise<void> {
    codeLater.open = false;
    await client.invalidateQueries({ queryKey: queries.firstTask().queryKey });
  }
</script>

{#snippet boss(size: number)}<FeltAvatar owner={{ kind: "chief" }} {size} role="hero" />{/snippet}
<Office fadesIn page={() => document.querySelector(".board-workspace-right")} chair={boss} picked={bossLooksDifferent(avatars.data)}>
  <ConnectGitHub skip="Not now" ondone={done} />
</Office>
