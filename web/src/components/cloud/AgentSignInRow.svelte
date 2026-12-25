<script lang="ts">
  import { endAgentSignIn } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import type { AgentSignIn } from "../../lib/cloud/setupSteps";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The sign-in of an agent that the home keeps for all cloud computers. */
  let { signIn, name, icon }: { signIn: AgentSignIn; name: string; icon: string } = $props();
  const again = () => setUpCloud({ agent: signIn.backend_key, again: signIn.backend_key });
</script>

{#snippet key()}<Button onclick={again}>Sign in again</Button>{/snippet}
<CloudAccountRow rowId={`agent:${signIn.backend_key}`} {name} {icon} account={signIn.account_label} ended={signIn.state === "ended"} tasks={signIn.task_count}
  about={signIn.state === "ended" ? undefined : "Works on cloud computers."} start={key} onagain={again} disconnect={() => endAgentSignIn(signIn.backend_key)} />
