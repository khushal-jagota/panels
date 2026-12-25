<script lang="ts">
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import type { SlackState, SlackTokens } from "../../../../server/boss_chat/slack/contracts";
  import { connectBossInSlack, CREATE_SLACK_APP, disconnectBossInSlack, refusedToken, SLACK_APPS } from "../../lib/connections/bossInSlack";
  import { messageTimeLabel } from "../../lib/conversation/transcript";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import CopyLine from "./CopyLine.svelte";
  import DangerButton from "./DangerButton.svelte";
  import ExpandingRow from "./ExpandingRow.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";
  import SecretInput from "./SecretInput.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* Connects the User's own Slack app to The Boss, in two steps, and shows how the connection is. */
  const META: Record<SlackState["state"], string> = {
    not_connected: "Connect", waiting_for_code: "Waits for your code", connected: "Connected", no_connection: "No connection", connect_again: "Connect again",
  };
  const AGAIN: Record<Extract<SlackState, { state: "connect_again" }>["reason"], string> = {
    key_refused: "Slack does not accept the key any more.",
    key_needs_value: "The key needs its value again.",
    other_workspace: "This key is for another workspace.",
  };
  const client = useQueryClient();
  const query = createQuery(() => queries.bossInSlack());
  const slack = $derived(query.data);
  let open = $state(false);
  let tokens = $state<SlackTokens>({ bot_token: "", app_token: "" });
  let busy = $state<"connect" | "disconnect" | null>(null);
  let error = $state<{ text: string; field: keyof SlackTokens | null } | null>(null);
  const ready = $derived(tokens.bot_token.trim() !== "" && tokens.app_token.trim() !== "");
  const time = (seconds: number): string => messageTimeLabel(seconds)?.short ?? "";

  // What the User must do or know stands open.
  $effect(() => { if (slack && slack.state !== "not_connected" && slack.state !== "connected") open = true; });

  // A code that ended or was canceled leaves the app in Slack, so the User does not make a second one.
  let codeEnded = $state(false);
  $effect(() => { if (slack && slack.state !== "not_connected") codeEnded = slack.state === "waiting_for_code"; });

  async function change(kind: "connect" | "disconnect", request: () => Promise<SlackState>): Promise<void> {
    if (busy) return;
    busy = kind;
    error = null;
    try {
      const next = await request();
      await client.cancelQueries({ queryKey: queries.bossInSlack().queryKey });
      client.setQueryData(queries.bossInSlack().queryKey, next);
      tokens = { bot_token: "", app_token: "" };
    } catch (problem) { error = { text: errorMessage(problem), field: refusedToken(problem) }; }
    finally { busy = null; }
  }
  const connect = () => { if (ready) void change("connect", () => connectBossInSlack({ ...tokens })); };
  const disconnect = () => void change("disconnect", disconnectBossInSlack);
</script>

{#snippet token(field: keyof SlackTokens, label: string, start: string)}
  <SecretInput bind:value={tokens[field]} {label} placeholder={`${start}…`} disabled={busy !== null} onenter={connect} />
  {#if error?.field === field}<p class="error" role="alert">{error.text}</p>{/if}
{/snippet}
{#snippet steps(hasApp: boolean)}
  <form autocomplete="off" onsubmit={event => { event.preventDefault(); connect(); }}>
    <ol>
      {#if hasApp}<li><p>Open “The Boss” in the list of your Slack apps.</p>
        <Button href={SLACK_APPS} target="_blank" rel="noopener noreferrer">Open your Slack apps ↗</Button></li>
      {:else}<li><p>Create the app in Slack. Pick your workspace, press Next and then Create. On the next page, press Install to Workspace.</p>
        <Button href={CREATE_SLACK_APP} target="_blank" rel="noopener noreferrer">Create the app in Slack ↗</Button></li>{/if}
      <li><p>Paste the bot token. In Slack, it is on the page OAuth &amp; Permissions.</p>{@render token("bot_token", "Bot token", "xoxb-")}</li>
      <li><p>Paste the app-level token. In Slack, open Basic Information and go to App-Level Tokens. Generate a token with the scope connections:write.</p>{@render token("app_token", "App-level token", "xapp-")}</li>
    </ol>
    <p class="small">In a company workspace, the owners can ask Slack for an export of this chat.</p>
    {#if error && !error.field}<p class="error" role="alert">{error.text}</p>{/if}
    <div class="foot">
      <button type="submit" class="button button--primary" disabled={busy !== null || !ready}>{busy === "connect" ? "Checking…" : "Continue"}</button>
      {#if slack?.state === "connect_again"}{@render end()}{/if}
    </div>
  </form>
{/snippet}
{#snippet end()}
  <DangerButton label="Disconnect" question="Disconnect Slack?" busy={busy === "disconnect" ? "Disconnecting…" : null} onconfirm={disconnect} />
{/snippet}

{#if slack}
  <ExpandingRow rowId="boss-in-slack" name="The Boss in Slack" bind:open
    meta={slack.state === "connected" ? `Connected to ${slack.team_name}` : META[slack.state]}>
    {#snippet icon()}<ServiceIcon service="slack" name="Slack" />{/snippet}
    <div class="slack" data-boss-in-slack={slack.state}>
      {#if slack.state === "not_connected"}
        {#if slack.problem}<p class="error" role="alert">Slack did not let the app post. Use the two tokens of the same app, and connect again.</p>
        {:else if codeEnded}<p role="status">The code does not work any more. Paste the two tokens again to get a new one.</p>
        {:else}<p>Write to The Boss from Slack and get the answer there.</p>{/if}
        {@render steps(slack.problem !== undefined || codeEnded)}
      {:else if slack.state === "waiting_for_code"}
        <p>Send this code to “The Boss” in Slack:</p>
        <CopyLine text={`${slack.code.slice(0, 4)} ${slack.code.slice(4)}`} label="Code" large />
        <p class="waiting" role="status"><span class="spin" aria-hidden="true"></span>Waits for your message. The code works until {time(slack.ends_at)}.</p>
        <div class="foot">
          <Button variant="primary" href={slack.open_slack} target="_blank" rel="noopener noreferrer">Open Slack ↗</Button>
          <Button variant="ghost" disabled={busy !== null} onclick={disconnect}>Cancel</Button>
        </div>
      {:else if slack.state === "connect_again"}
        <p class="error" role="alert">{AGAIN[slack.reason]} Connect again.</p>
        {@render steps(true)}
      {:else}
        {#if slack.state === "no_connection"}<p role="status">No connection to Slack since {time(slack.since)}. It tries again by itself.</p>
        {:else}<p>Write to “The Boss” in Slack. 👀 on your message means that The Boss has it.</p>{/if}
        <div class="foot"><span></span>{@render end()}</div>
      {/if}
      {#if error && !error.field && slack.state !== "not_connected" && slack.state !== "connect_again"}<p class="error" role="alert">{error.text}</p>{/if}
    </div>
  </ExpandingRow>
{:else if query.isError}
  <div class="note" role="alert"><span>Could not load Slack.</span><Button disabled={query.isFetching} onclick={() => void query.refetch()}>Try again</Button></div>
{:else}
  <RowSkeletons rows={1} icon label="Loading Slack…" />
{/if}

<style>
  .slack, form { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); }
  p { margin:0; font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); }
  ol { display:grid; gap:var(--space-4); margin:0; padding:0 0 0 20px; font-size:var(--type-row); color:var(--tone-tertiary); }
  li { padding-left:var(--space-1); }
  li p { margin-bottom:var(--space-2); }
  li .error { margin:var(--space-2) 0 0; }
  li > :global(.secret) { width:100%; background:var(--surface-recessed); }
  .small { font-size:var(--type-small); color:var(--tone-tertiary); }
  .error { color:var(--accent-error); }
  .foot { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); }
  .waiting { display:flex; align-items:center; gap:var(--space-2); }
  .spin { flex:none; width:14px; height:14px; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:panels-spin var(--motion-loop-spin) linear infinite; }
  .note { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); min-height:42px; padding:0 var(--space-4); font-size:var(--type-row); color:var(--tone-tertiary); }
  @media (prefers-reduced-motion:reduce) { .spin { animation:none; } }
</style>
