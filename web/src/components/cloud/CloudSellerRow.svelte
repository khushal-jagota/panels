<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { CLOUD_SELLER } from "../../lib/cloud/words";
  import { disconnect } from "../../lib/connections/connect";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The account that pays for the cloud computers. */
  let { account }: { account: ConnectionAccount } = $props();
  const computers = createQuery(() => queries.cloudComputers());
</script>

{#snippet links()}
  <Button href={CLOUD_SELLER.billing_page} target="_blank" rel="noopener noreferrer">Spending ↗</Button>
  <Button href={CLOUD_SELLER.billing_page} target="_blank" rel="noopener noreferrer">Billing ↗</Button>
{/snippet}
<CloudAccountRow rowId={account.service} name={account.service_name} icon={CLOUD_SELLER.icon} account={account.name} ended={account.state === "signed_out"}
  tasks={computers.data?.computers.length ?? 0} start={links}
  onagain={() => setUpCloud({ agent: "", again: CLOUD_SELLER.key })} disconnect={() => disconnect(account.account_id)} />
