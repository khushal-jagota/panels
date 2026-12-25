<script lang="ts">
  import type { CloudAccount } from "../../../../server/shared/connections";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { CLOUD_SELLER, lostComputersWarning } from "../../lib/cloud/words";
  import { disconnect } from "../../lib/connections/connect";
  import { sayLoginNotEnded } from "../../lib/connections/loginNotEnded";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The account that pays for the cloud computers. */
  let { account }: { account: CloudAccount } = $props();
  async function leave(): Promise<void> {
    if ((await disconnect(account.account_id)).ended === false) sayLoginNotEnded(account.service);
  }
</script>

{#snippet links()}
  <Button href={account.billing_address} target="_blank" rel="noopener noreferrer">Spending ↗</Button>
  <Button href={account.billing_address} target="_blank" rel="noopener noreferrer">Billing ↗</Button>
{/snippet}
<CloudAccountRow rowId={account.service} name={account.service_name} icon={CLOUD_SELLER.icon} account={account.name} ended={account.state === "signed_out"}
  tasks={account.task_count} held={account.state === "active" && account.task_count > 0} warning={account.task_count > 0 ? lostComputersWarning(account.task_count) : undefined} start={links}
  onagain={() => setUpCloud({ agent: "", again: CLOUD_SELLER.key })} disconnect={leave} />
