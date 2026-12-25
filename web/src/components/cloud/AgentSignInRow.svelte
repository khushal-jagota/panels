<script lang="ts">
  import { endAgentSignIn } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import type { AgentSignIn } from "../../lib/cloud/setupSteps";
  import { agentWorksLine, signInLabel } from "../../lib/cloud/words";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The sign-in or the key of an agent that the home keeps for all cloud computers. */
  let { signIn, name, icon }: { signIn: AgentSignIn; name: string; icon: string } = $props();
  const isKey = $derived(signIn.kind === "key");
  const again = () => setUpCloud({ agent: signIn.backend_key, again: signIn.backend_key });
</script>

{#snippet key()}<Button onclick={again}>{isKey ? "Use a new key" : "Sign in again"}</Button>{/snippet}
<CloudAccountRow rowId={`agent:${signIn.backend_key}`} {name} {icon} account={signInLabel(signIn)} ended={signIn.state === "ended"} tasks={signIn.task_count}
  about={signIn.state === "ended" ? (isKey ? `${name} needs a new key.` : undefined) : agentWorksLine(signIn)}
  {isKey} warning={isKey ? `The key still works at ${signIn.company}. Delete it there too.` : undefined} start={key} onagain={again} disconnect={() => endAgentSignIn(signIn.backend_key)} />
