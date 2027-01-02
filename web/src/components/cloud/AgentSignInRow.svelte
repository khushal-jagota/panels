<script lang="ts">
  import { endAgentSignIn } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import type { AgentSignIn } from "../../lib/cloud/setupSteps";
  import { agentWorksLine, needsKeyLine } from "../../lib/cloud/words";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The sign-in or the key of an agent that the home keeps for all cloud computers. */
  let { signIn, name, icon, account }: { signIn: AgentSignIn; name: string; icon: string; account: string | null } = $props();
  const id = $derived(signIn.account_id ?? signIn.backend_key);
  const isKey = $derived(signIn.kind === "key");
  const again = () => setUpCloud({ agent: id, again: id });
</script>

{#snippet key()}<Button onclick={again}>{isKey ? "Use a new key" : "Sign in again"}</Button>{/snippet}
<CloudAccountRow rowId={`agent:${id}`} {name} {icon} {account} ended={signIn.state === "ended"} tasks={signIn.task_count}
  about={signIn.state !== "ended" ? agentWorksLine(signIn) : isKey ? needsKeyLine(name, signIn) : signIn.problem ?? undefined}
  {isKey} warning={isKey ? `The key still works at ${signIn.company}. Delete it there too.` : undefined} start={key} onagain={again} disconnect={() => endAgentSignIn(id)} />
