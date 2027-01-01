<script lang="ts">
  import type { MacRight } from "../../../../server/shared/connections";
  import { createQuery } from "../../lib/createQuery";
  import { ALLOW_AGAIN, CLOSED, RIGHTS } from "../../lib/connections/allowAgain";
  import { connectionProblem } from "../../lib/connections/problem";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* What macOS must allow again after the new name. It goes when nothing is left to allow. */
  let { machineId }: { machineId: string } = $props();
  const query = createQuery(() => queries.macAllowAgain(machineId));
  const waits = $derived(query.data?.waits ?? null);
  /** macOS shows its question or its settings for this row on the Mac. */
  let opened = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let error = $state<{ row: string; text: string } | null>(null);

  async function press(row: string, path: string, body: object) {
    busy = opened = row; error = null;
    try { await mutateJson(path, { method: "POST", body, limitMs: 60_000 }); }
    catch (cause) { opened = null; error = { row, text: connectionProblem(cause) }; }
    finally { busy = null; }
    await query.refetch();
  }
  const own = $derived(`/api/connections/imessage/allow-again/${encodeURIComponent(machineId)}`);
  const allow = (right: MacRight) => press(right, "/api/connections/imessage/setup", { machine_id: machineId, action: RIGHTS[right].action });
</script>

{#snippet row(id: string, label: string, allowed: boolean, words: { button: string; waits: string; help: string }, onclick: () => void)}
  {#if allowed}
    <SettingsRow {label} value={{ text: waits!.is_away ? ALLOW_AGAIN.lastLook : "✓ Allowed" }} rowId={`allow-again:${id}`} />
  {:else}
    <SettingsRow {label} rowId={`allow-again:${id}`} error={error?.row === id ? error.text : null}
      description={opened === id ? `${ALLOW_AGAIN.opened(waits!.name)} ${words.help}` : `${words.help} ${words.waits}`}>
      {#snippet control()}<Button disabled={waits!.is_away || busy !== null} {onclick}>{words.button}</Button>{/snippet}
    </SettingsRow>
  {/if}
{/snippet}

{#if waits}
  <div class="allow-again"><SettingsSection first title={ALLOW_AGAIN.title} note={waits.is_away ? `${ALLOW_AGAIN.note} ${ALLOW_AGAIN.away(waits.name)}` : ALLOW_AGAIN.note}>
    {#each waits.messages?.rights ?? [] as { right, state } (right)}
      {@const words = RIGHTS[right]}
      {@render row(right, words.label, state === "allowed", state === "closed" ? { ...words, help: CLOSED } : words, () => allow(right))}
    {/each}
    {#each waits.folders as folder (folder.name)}
      {@render row(folder.name, folder.name, folder.allowed, ALLOW_AGAIN.folders, () => press(folder.name, own, { action: "folders" }))}
    {/each}
    {#if waits.messages && !waits.messages.known}
      <SettingsRow label="Not sure?" description={ALLOW_AGAIN.unsure} rowId="allow-again:done" error={error?.row === "done" ? error.text : null}>
        {#snippet control()}<Button disabled={waits.is_away || busy !== null} onclick={() => press("done", own, { action: "done" })}>Done</Button>{/snippet}
      </SettingsRow>
    {/if}
  </SettingsSection></div>
{/if}

<style>
  .allow-again { margin-bottom:var(--page-block-gap); }
</style>
