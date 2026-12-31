<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { Snippet } from "svelte";
  import type { SlackState } from "../../../../server/boss_chat/slack/contracts";
  import { connectBossInSlack, CREATE_SLACK_APP, disconnectBossInSlack, SLACK_APPS } from "../../lib/connections/bossInSlack";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import BossPlaceRow from "./BossPlaceRow.svelte";
  import CopyLine from "./CopyLine.svelte";

  const FIELDS = {
    bot_token: { label: "Bot token", placeholder: "xoxb-…" },
    app_token: { label: "App-level token", placeholder: "xapp-…" },
  };
  const AGAIN: Record<Extract<SlackState, { state: "connect_again" }>["reason"], string> = {
    key_refused: "Slack does not accept the key any more.",
    key_needs_value: "The key needs its value again.",
    other_workspace: "This key is for another workspace.",
  };
  const query = createQuery(() => queries.bossInSlack());
  const slack = $derived(query.data);
  const again = $derived(slack?.state === "connect_again" ? AGAIN[slack.reason] : "Slack did not let the app post. Use the two tokens of the same app, and connect again.");
  const hasApp = $derived(slack?.state === "connect_again" || (slack?.state === "not_connected" && slack.problem !== undefined));
</script>

{#snippet steps(key: Snippet<[keyof typeof FIELDS]>)}
  <ol>
    {#if hasApp}<li><p>Open “The Boss” in the list of your Slack apps.</p>
      <Button href={SLACK_APPS} target="_blank" rel="noopener noreferrer">Open your Slack apps ↗</Button></li>
    {:else}<li><p>Create the app in Slack. Pick your workspace, press Next and then Create. On the next page, press Install to Workspace. If you made it before, open it in your Slack apps.</p>
      <div class="apps">
        <Button href={CREATE_SLACK_APP} target="_blank" rel="noopener noreferrer">Create the app in Slack ↗</Button>
        <Button variant="ghost" href={SLACK_APPS} target="_blank" rel="noopener noreferrer">Your Slack apps ↗</Button>
      </div></li>{/if}
    <li><p>Paste the bot token. In Slack, it is on the page OAuth &amp; Permissions.</p>{@render key("bot_token")}</li>
    <li><p>Paste the app-level token. In Slack, open Basic Information and go to App-Level Tokens. Generate a token with the scope connections:write.</p>{@render key("app_token")}</li>
  </ol>
  <p class="small">In a company workspace, the owners can ask Slack for an export of this chat.</p>
{/snippet}
{#snippet codeText()}
  {#if slack?.state === "waiting_for_code"}
    <p>Send this code to “The Boss” in Slack:</p>
    <CopyLine text={`${slack.code.slice(0, 4)} ${slack.code.slice(4)}`} label="Code" large />
  {/if}
{/snippet}
{#snippet openSlack()}
  {#if slack?.state === "waiting_for_code"}<Button variant="primary" href={slack.open_slack} target="_blank" rel="noopener noreferrer">Open Slack ↗</Button>{/if}
{/snippet}
{#snippet connected()}<p>Write to “The Boss” in Slack and send files there. Questions and Reviews come there when you wrote there last. Write /boss for a menu of the rest. 👀 on your message means that The Boss has it.</p>{/snippet}

<BossPlaceRow service="slack" name="Slack" {query} queryKey={queries.bossInSlack().queryKey} fields={FIELDS} connect={connectBossInSlack} disconnect={disconnectBossInSlack}
  connectedTo={slack && "team_name" in slack ? slack.team_name : ""} waitsFor="Waits for your code" {again} {steps} code={{ text: codeText, open: openSlack }} {connected} />

<style>
  .apps { display:flex; flex-wrap:wrap; gap:var(--space-2); }
</style>
