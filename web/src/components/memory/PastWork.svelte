<script lang="ts">
  import type { PastLoad } from "../../../../server/memory/contracts";
  import { mutateJson } from "../../lib/mutate";
  import Button from "../Button.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  let { loads, refresh }: { loads: PastLoad[]; refresh: () => Promise<unknown> } = $props();
  let pending = $state(false);
  let failed = $state("");
  const busy = $derived(loads.some(s => s.state === "adding" || s.state === "removing"));
  const day = (date: string) => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  function details(s: PastLoad) {
    const checked = new Date(s.checked_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
    const text = [s.checked_by + " checked for private words on " + checked + "."];
    if (s.already) text.push(s.already === 1 ? "One piece was left out because the memory already has it." : s.already + " pieces were left out because the memory already has them.");
    if (s.deferred) text.push(s.deferred + " left out to protect newer work.");
    if (s.failed) text.push(busy ? "The memory stopped. Try again to finish." : "The backup or check failed. Nothing changed.");
    else if (s.state === "ready" || s.state === "adding" || s.state === "removing") text.push("The memory will pause for a few minutes. Your staff can keep working.");
    else if (s.state === "added") text.push("Take back leaves changed pages and the work they need. History and backups stay.");
    else if (s.state === "stale") text.push("The memory changed. Ask for a new check.");
    else text.push(s.kept.length ? "The memory kept changed pages and the work they need." : "The memory took this work back.");
    return text.join(" ");
  }
  async function act(s: PastLoad) {
    pending = true;
    failed = "";
    try {
      const action = s.state === "ready" ? "add" : s.state === "added" ? "undo" : "retry";
      await mutateJson("/api/memory/past-work/" + s.id + "/" + action, { method: "POST" });
      await refresh();
    } catch { failed = s.id; }
    finally { pending = false; }
  }
</script>

<SettingsSection title="Past work">
  {#each loads as s (s.id)}
    {@const count = s.pages + (s.pages === 1 ? " page" : " pages") + " and " + s.items + (s.items === 1 ? " piece" : " pieces") + " of work"}
    {@const dates = s.from === s.until ? " on " + day(s.from) : ", from " + day(s.from) + " to " + day(s.until)}
    {@const status = {ready:"",adding:"Adding ",added:"Added ",removing:"Taking back ",removed:"Taken back · ",stale:"Check again · "}[s.state]}
    <SettingsRow label={status + count + dates} description={details(s)} error={failed === s.id ? "Could not start. Try again." : null}>
      {#snippet control()}
        {#if s.failed || s.state === "ready" || s.state === "added"}
          <Button disabled={pending || (busy && !s.failed)} onclick={() => void act(s)}>{s.failed ? "Try again" : s.state === "ready" ? "Add" : "Take back"}</Button>
        {/if}
      {/snippet}
      {#snippet after()}
        {#if s.kept.length && s.state === "removed"}
          <details><summary>What stayed ({s.kept.length})</summary>
            <ul>{#each s.kept as page}<li>{page}</li>{/each}</ul>
          </details>
        {/if}
      {/snippet}
    </SettingsRow>
  {/each}
</SettingsSection>
<style>
  details { overflow-wrap: anywhere; font-size: var(--type-small); }
  summary { cursor: pointer; }
</style>
