<script lang="ts">
  import { endAgentSignIn } from "../../lib/cloud/requests";
  import { setUpCloud } from "../../lib/cloud/setup";
  import type { ListedSignIn } from "../../../../server/agent_sign_ins/contracts";
  import { agentWorksLine } from "../../lib/cloud/words";
  import Button from "../Button.svelte";
  import CloudAccountRow from "./CloudAccountRow.svelte";

  /* The sign-in or the key of an agent that the home keeps for all cloud computers. */
  let { signIn, name, icon }: { signIn: ListedSignIn; name: string; icon: string } = $props();
  const isKey = $derived(signIn.kind === "key");
  const until = $derived(signIn.ends_at === null ? null : `Until ${new Date(signIn.ends_at * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`);
  const again = () => setUpCloud({ agent: signIn.backend_key, again: signIn.backend_key });
</script>

{#snippet key()}<Button onclick={again}>{isKey ? "Use a new key" : "Sign in again"}</Button>{/snippet}
<CloudAccountRow rowId={`agent:${signIn.backend_key}`} {name} {icon} account={signIn.account_label ?? until} ended={signIn.state === "ended"} tasks={signIn.task_count}
  about={signIn.state === "ended" ? (isKey ? `${name} needs a new key.` : undefined) : agentWorksLine(signIn)}
  {isKey} warning={isKey ? `The key still works at ${signIn.company}. Delete it there too.` : undefined} start={key} onagain={again} disconnect={() => endAgentSignIn(signIn.backend_key)} />
