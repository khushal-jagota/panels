<script lang="ts">
  import { onMount } from "svelte";
  import { fetchJson } from "../../lib/api";
  import { connectWithKey } from "../../lib/connections/connect";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";

  let { finish, account }: { finish: (id: string) => void; account?: string } = $props();
  type Mac = { machine_id: string; name: string; is_away: boolean };
  type Step = "disk" | "contacts" | "automation" | "ready";
  const root = "/api/connections/imessage";
  const steps = [
    { id: "disk", title: "Full Disk Access", reason: "Read chats and files on this Mac. This permission also gives access to other files.", help: "Open Settings, then drag the helper from Finder into Full Disk Access and turn it on.", button: "Open Settings on Mac" },
    { id: "contacts", title: "Contacts", reason: "Show names in chats and on the card before sending.", help: "Allow Contacts on the Mac. If there is no prompt, check Privacy & Security → Contacts.", button: "Allow Contacts on Mac" },
    { id: "automation", title: "Automation", reason: "Check the signed-in account and send through Messages. This check sends nothing.", help: "Allow the helper to control Messages. If there is no prompt, check Privacy & Security → Automation.", button: "Allow Automation on Mac" },
  ] as const;
  let helper = $state("Regular Staff Messages Helper");
  let macs = $state<Mac[]>([]);
  let mac = $state<Mac>();
  let step = $state<Step>();
  let opened = $state(false);
  let busy = $state(true);
  let error = $state("");
  let live = true;
  onMount(() => { void list(); return () => { live = false; }; });
  async function list() {
    busy = true;
    mac = undefined;
    step = undefined;
    error = "";
    try { macs = await fetchJson(root + "/macs"); }
    catch (e) { error = connectionProblem(e); }
    finally { busy = false; }
  }
  async function check(machine: Mac, action: string) {
    mac = machine;
    error = "";
    busy = true;
    try {
      if (action === "ready") {
        const result = await connectWithKey({ service: "imessage", account_id: account, auth_type: "custom_credential", fields: { machine_id: machine.machine_id } });
        if (live) finish(result.account_id);
      } else {
        const result = await fetchJson<{step: Step; helper: string}>(root + "/setup", { method:"POST", body:{machine_id: machine.machine_id, action}, limitMs:60000 });
        opened = result.step === action;
        helper = result.helper;
        step = result.step;
      }
    } catch (e) { error = connectionProblem(e); }
    finally { busy = false; }
  }
</script>

<div class="setup">
  {#if error}<p role="alert">{error}</p>{/if}
  {#if !mac}
    {#if busy}<RowSkeletons rows={1} label="Looking for Macs…" />
    {:else}
      <p>Choose an awake Mac with Messages open and signed in. Your agents will use the account on that Mac.</p>
      {#each macs as item (item.machine_id)}
        <Button class="wide" disabled={item.is_away} onclick={() => check(item, "status")}>{item.name}{item.is_away ? " · Away" : ""}</Button>
      {:else}<p>Join a Mac or update Regular Staff on it first.</p>{/each}
      {#if !macs.some(m => !m.is_away)}<Button class="wide" onclick={list}>Check again</Button>{/if}
    {/if}
  {:else}
    <p class="note">GBrain Helper reads for Memory. {helper} needs its own permissions on {mac.name} to read and send for Connections.</p>
    {#each steps as item, i}
      {#if step === item.id}
        <section>
          <strong>{i + 1} of 3 · {item.title}</strong>
          <p>{item.reason}</p><p>{item.help}</p>
          <Button class="wide" variant="primary" disabled={busy} onclick={() => mac && check(mac, opened ? "status" : item.id)}>{busy ? "Checking…" : opened ? "Check again" : item.button}</Button>
        </section>
      {:else if step && (step === "ready" || i < steps.findIndex(s => s.id === step))}
        <span class="ok">✓ {item.title} works</span>
      {/if}
    {/each}
    {#if step === "ready"}
      <p>Replies use the chat’s current service, including SMS and RCS. Your Connections permissions decide when to ask.</p>
      <Button variant="primary" class="wide" disabled={busy} onclick={() => mac && check(mac, "ready")}>Connect iMessage</Button>
    {:else if !step}
      <Button class="wide" disabled={busy} onclick={() => mac && check(mac, "status")}>{busy ? "Checking…" : "Check again"}</Button>
    {/if}
    <Button class="wide" disabled={busy} onclick={list}>Choose another Mac</Button>
  {/if}
</div>

<style>
  .setup, section { display:grid; gap:var(--space-3); line-height:1.45; }
  section { border-radius:var(--radius-lg); padding:var(--space-4); background:var(--surface-recessed); }
  p { margin:0; }
  .note, .ok { font-size:var(--type-small); color:var(--tone-secondary); }
  [role="alert"] { color:var(--accent-error); }
</style>
