<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { onMount } from "svelte";
  import { fetchJson } from "../../lib/api";
  import { connectWithKey, type ConnectRequest } from "../../lib/connections/connect";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";

  let { close, connected, account }: { close: () => void; connected: (id: string) => void; account?: ConnectRequest["account"] } = $props();
  type Mac = { machine_id: string; name: string; is_away: boolean; sending?: boolean };
  type Permission = "disk" | "contacts" | "automation";
  type Access = Record<Permission, boolean>;
  const root = "/api/connections/imessage";
  let helper = $state("Regular Staff Messages Helper");
  const choices = $derived([
    { id: "automation", label: "Allow sending", title: "Sending", reason: "Allow control of Messages to send an iMessage to an exact number or email.", help: "Open Messages and sign in. Check Privacy & Security → Automation → Messages." },
    { id: "disk", label: "Allow reading", title: "Chat history", reason: "Read messages, check recipients in existing chats and send files. Full Disk Access also covers your other files.", help: `Drag ${helper} from Finder into Full Disk Access and turn it on.` },
    { id: "contacts", label: "Allow names", title: "Contact names", reason: "Match numbers and email addresses to names in Contacts. You still see the exact recipients.", help: "Check Privacy & Security → Contacts on the Mac." },
  ] as const);
  let macs = $state<Mac[]>([]);
  let mac = $state<Mac>();
  const memory = createQuery(() => queries.memory());
  const usesMemoryHelper = $derived(Object.values(memory.data?.mac_sources ?? {}).some(source => source?.on && source.machine_id === mac?.machine_id));
  let access = $state<Access>();
  let linked = $state<string>();
  let opened = $state<Permission>();
  let busy = $state(true);
  let error = $state("");
  let live = true;
  onMount(() => { void list(); return () => { live = false; }; });
  async function list(auto = true) {
    busy = true;
    mac = undefined;
    access = undefined;
    opened = undefined;
    error = "";
    try {
      linked = account?.state === "active" ? account.account_id : undefined;
      macs = await fetchJson(root + "/macs" + (linked ? "?account_id=" + encodeURIComponent(linked) : ""));
      if (auto && macs.length === 1 && !macs[0]!.is_away) await check(macs[0]!);
    } catch (e) { error = connectionProblem(e); }
    finally { busy = false; }
  }
  async function link(machine: Mac) {
    const result = await connectWithKey({ service: "imessage", account_id: linked ?? account?.account_id, auth_type: "custom_credential", fields: { machine_id: machine.machine_id } });
    if (!live) return;
    linked = result.account_id;
    machine.sending = access?.automation;
    connected(linked);
  }
  async function check(machine: Mac, choice?: Permission | "connect") {
    mac = machine;
    error = "";
    busy = true;
    try {
      if (choice === "connect") return await link(machine);
      const action = choice && opened !== choice ? choice : "status";
      const result = await fetchJson<{access: Access; helper: string}>(root + "/setup", { method:"POST", body:{machine_id: machine.machine_id, action}, limitMs:60000 });
      if (!live) return;
      helper = result.helper;
      access = result.access;
      opened = choice && !access[choice] ? choice : undefined;
      if (choice && access[choice] && choice !== "contacts" && (!linked || choice === "automation")) await link(machine);
    } catch (e) { error = connectionProblem(e); }
    finally { busy = false; }
  }
</script>

<div class="setup">
  {#if error}<p role="alert">{error}</p>{/if}
  {#if !mac || !access}
    {#if busy}<RowSkeletons rows={1} label="Checking Mac permissions…" />
    {:else}
      <p>Choose an awake Mac. To send, keep Messages open and signed in.</p>
      {#each macs as item (item.machine_id)}
        <Button class="wide" disabled={item.is_away} onclick={() => check(item)}>{item.name}{item.is_away ? " · Away" : ""}</Button>
      {:else}<p>Join a Mac or update Regular Staff on it first.</p>{/each}
      {#if !macs.some(m => !m.is_away)}<Button class="wide" onclick={() => list()}>Check again</Button>{/if}
    {/if}
  {:else}
    <p class="machine"><strong>{mac.name}</strong>{#if linked}<span>Connected</span>{/if}</p>
    <div class="choices">
      {#each choices as item}
        <section>
          <div class="row">
            <strong>{item.title}</strong>
            {#if access[item.id]}
              <span class="allowed">✓ Allowed</span>
            {:else}
              <Button disabled={busy} onclick={() => mac && check(mac, item.id)}>{opened === item.id ? "Check again" : item.label}</Button>
            {/if}
          </div>
          <p>{opened === item.id ? item.help : item.reason}</p>
        </section>
      {/each}
    </div>
    {#if access.automation && access.disk}<p class="note">Replies use the chat’s service, including SMS and RCS. Your tool permissions decide when agents ask.</p>{/if}
    {#if (!linked && (access.automation || access.disk)) || (linked && access.automation && !mac.sending)}
      <Button class="wide" variant="primary" disabled={busy} onclick={() => mac && check(mac, "connect")}>Connect iMessage</Button>
    {:else if linked}
      <Button class="wide" variant="primary" disabled={busy} onclick={close}>Done</Button>
    {/if}
    {#if !linked && macs.length > 1}<Button class="wide" disabled={busy} onclick={() => list(false)}>Choose another Mac</Button>{/if}
    {#if usesMemoryHelper}
      <p class="note">{helper} asks separately from GBrain Helper, which reads for Memory.</p>
    {/if}
  {/if}
</div>

<style>
  .setup { display:grid; gap:var(--space-3); line-height:1.45; }
  .machine, .row { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); }
  p { margin:0; }
  .machine span, .note, section p, .allowed { font-size:var(--type-small); color:var(--tone-secondary); }
  .choices { border-radius:var(--radius-lg); padding-inline:var(--space-4); background:var(--surface-recessed); }
  section { padding-block:var(--space-3); }
  section + section { border-top:1px solid var(--border-raised); }
  section p { margin-top:var(--space-1); }
  .allowed { color:var(--tone-primary); }
  [role="alert"] { color:var(--accent-error); }
</style>
