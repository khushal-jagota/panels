<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { Snippet } from "svelte";
  import { connectBossInTelegram, disconnectBossInTelegram } from "../../lib/connections/bossInTelegram";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import BossPlaceRow from "./BossPlaceRow.svelte";

  const FIELDS = { token: { label: "Key of the bot", placeholder: "123456:ABC…" } };
  const query = createQuery(() => queries.bossInTelegram());
  const telegram = $derived(query.data);
  const again = $derived(telegram?.state === "connect_again" && telegram.reason === "key_refused" ? "Telegram does not accept the key any more." : "The saved key is missing or is for another bot.");
</script>

{#snippet steps(key: Snippet<["token"]>)}
  <ol>
    <li><p>Open BotFather in Telegram and send /newbot. Give the bot a name, for example The Boss, and then a user name that ends in “bot”. If you made it before, send /mybots.</p>
      <Button href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">Open BotFather ↗</Button></li>
    <li><p>BotFather answers with a key. Paste it here.</p>{@render key("token")}</li>
  </ol>
{/snippet}
{#snippet codeText()}<p>Open your bot in Telegram and press Start. The link holds a one-time code for your account.</p>{/snippet}
{#snippet openTelegram()}
  {#if telegram?.state === "waiting_for_code"}<Button variant="primary" href={telegram.open_telegram} target="_blank" rel="noopener noreferrer">Open Telegram ↗</Button>{/if}
{/snippet}
{#snippet connected()}<p>Write to @{telegram && "bot_name" in telegram ? telegram.bot_name : ""} in Telegram and send files there. Questions and Reviews come there when you wrote there last. Write /menu for the rest. 👀 on your message means that The Boss has it.</p>{/snippet}

<BossPlaceRow service="telegram" name="Telegram" {query} queryKey={queries.bossInTelegram().queryKey} fields={FIELDS} connect={({ token }) => connectBossInTelegram(token)} disconnect={disconnectBossInTelegram}
  connectedTo={telegram && "bot_name" in telegram ? `@${telegram.bot_name}` : ""} waitsFor="Waits for Start" {again} {steps} code={{ text: codeText, open: openTelegram }} {connected} />
