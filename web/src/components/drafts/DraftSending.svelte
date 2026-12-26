<script lang="ts">
  import { connectService } from "../../lib/connections/connect";
  import type { DraftSendingState } from "../../lib/drafts/draftSending.svelte";
  import { queryClient } from "../../lib/queryClient";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import DraftStatus from "./DraftStatus.svelte";

  /* What happens with the message, above the note and the buttons. */
  let { sending }: { sending: DraftSendingState } = $props();
  const view = $derived(sending.view);
  const block = $derived(view?.block?.kind);
  async function signIn(): Promise<void> {
    if (!view) return;
    const { service, service_name, id } = view.account;
    const { accounts } = (await queryClient.fetchQuery(queries.connections())).body;
    connectService({ service, name: service_name, account: accounts.find(({ account_id }) => account_id === id) });
  }
</script>

{#if view}
  <div class="sending">
    <DraftStatus {view} offline={sending.offline} pressed={sending.goesOut && view.state !== "sent"} action={block === "signed_out" || block === "off" ? fix : undefined} />
    {#if sending.error}<ErrorLine error={sending.error} />{/if}
  </div>
{/if}
{#snippet fix()}
  <div class="fix">
    {#if block === "signed_out"}<Button variant="secondary" data-draft-sign-in onclick={() => void signIn()}>Sign in</Button>
    {:else}<Button variant="secondary" data-draft-permissions href="#/settings/connections">Open permissions</Button>{/if}
  </div>
{/snippet}

<style>
  .sending { margin-top:var(--space-5); }
  .sending:not(:has(> *)) { display:none; }
  .fix { margin-top:var(--space-3); }
</style>
