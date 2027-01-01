<script lang="ts">
  import { onMount } from "svelte";
  import { fetchJson } from "../../lib/api";
  import { connectWithKey, type ConnectRequest } from "../../lib/connections/connect";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";

  let { request, close, connected }: { request: ConnectRequest; close: () => void; connected: (id: string) => void } = $props();
  const account = $derived(request.account);
  type Mac = { machine_id: string; name: string; is_away: boolean; sending?: boolean; needs_helper?: boolean };
  type Permission = "disk" | "contacts" | "automation";
  type Access = Record<Permission, boolean>;
  const root = "/api/connections/imessage";
  let helper = $state("Regular Staff Messages Helper");
  const choices = $derived([
    { id: "disk", label: "Allow reading", title: "Chat history", reason: "Read messages, check recipients in existing chats and send files. Full Disk Access also covers your other files.", help: `Drag ${helper} from Finder into Full Disk Access and turn it on.` },
    { id: "contacts", label: "Allow names", title: "Contact names", reason: "Match numbers and email addresses to names in Contacts. You still see the exact recipients.", help: "Check Privacy & Security → Contacts on the Mac." },
    { id: "automation", label: "Allow sending", title: "Sending", reason: "Off until you allow it. Agents can then send an iMessage to an exact number or email.", help: "Open Messages and sign in. Check Privacy & Security → Automation → Messages." },
  ] as const);
  let macs = $state<Mac[]>([]);
  let mac = $state<Mac>();
  let access = $state<Access>();
  let linked = $state<string>();
  /** macOS can allow sending before the person allows it here. */
  const allowed = (choice: Permission) => !!access?.[choice] && (choice !== "automation" || !!mac?.sending);
  let opened = $state<Permission>();
  /** The name of the other entry under Full Disk Access on the Mac, while it is on. */
  let turnOff = $state<string>();
  let busy = $state(true);
  let error = $state("");
  let live = true;
  let looking: ReturnType<typeof setInterval> | undefined;
  onMount(() => { void list(); return () => { live = false; clearInterval(looking); }; });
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
  async function link(machine: Mac, sending: boolean) {
    const result = await connectWithKey({ service: "imessage", account_id: linked ?? account?.account_id, auth_type: "custom_credential", fields: { machine_id: machine.machine_id, ...(sending ? { sending: "true" } : {}) } });
    if (!live) return;
    linked = result.account_id;
    if (sending) mac = { ...machine, sending };
    connected(linked);
  }
  const ask = (machine: Mac, action: string) =>
    fetchJson<{ access: Access; helper: string; turn_off_full_disk_access?: string }>(root + "/setup", { method:"POST", body:{machine_id: machine.machine_id, action}, limitMs:60000 });
  /** The line goes away by itself after the person turns the entry off on the Mac. */
  async function showFullDiskAccess(machine: Mac, action = "full_disk_access") {
    clearInterval(looking);
    try { turnOff = (await ask(machine, action)).turn_off_full_disk_access; }
    catch (e) { error = connectionProblem(e); return; }
    if (live && turnOff) looking = setInterval(() => { if (!busy) void showFullDiskAccess(machine, "status"); }, 5000);
  }
  async function check(machine: Mac, choice?: Permission | "connect") {
    mac = machine;
    error = "";
    busy = true;
    try {
      if (choice === "connect") return await link(machine, false);
      const action = choice && opened !== choice ? choice : "status";
      const result = await ask(machine, action);
      if (!live) return;
      helper = result.helper;
      access = result.access;
      turnOff = result.turn_off_full_disk_access;
      opened = choice && !access[choice] ? choice : undefined;
      if (choice && access[choice] && (!linked || choice === "automation")) await link(machine, choice === "automation");
    } catch (e) { error = connectionProblem(e); }
    finally { busy = false; }
  }
</script>

<div class="setup">
  {#if error}<p role="alert">{error}</p>{/if}
  {#if !mac || !access}
    {#if busy}
      {#if mac?.needs_helper}<p role="status">Getting {helper} for {mac.name}…</p>{/if}
      <RowSkeletons rows={1} label="Checking Mac permissions…" />
    {:else if mac && error}<Button class="wide" onclick={() => mac && check(mac)}>Try again</Button>
      {#if macs.length > 1}<Button class="wide" onclick={() => list(false)}>Choose another Mac</Button>{/if}
    {:else}
      <p>Choose an awake Mac. You allow each access once, on the Mac.</p>
      {#each macs as item (item.machine_id)}
        <Button class="wide" disabled={item.is_away} onclick={() => check(item)}>{item.name}{item.is_away ? " · Away" : ""}</Button>
      {:else}<p>Join a Mac or update Regular Staff on it first.</p>{/each}
      {#if !macs.some(m => !m.is_away)}<Button class="wide" onclick={() => list()}>Check again</Button>{/if}
    {/if}
  {:else}
    {#if linked && request.connected && access[request.right ?? "disk"]}{@render request.connected(linked)}{/if}
    <p class="machine"><strong>{mac.name}</strong>{#if linked}<span>Connected</span>{/if}</p>
    <div class="choices">
      {#each choices as item}
        <section>
          <div class="row">
            <strong>{item.title}</strong>
            {#if allowed(item.id)}
              <span class="allowed">✓ Allowed</span>
            {:else}
              <Button disabled={busy} onclick={() => mac && check(mac, item.id)}>{opened === item.id ? "Check again" : item.label}</Button>
            {/if}
          </div>
          <p>{opened === item.id ? item.help : item.reason}</p>
        </section>
      {/each}
    </div>
    {#if turnOff}
      <p class="note">iMessage no longer needs Full Disk Access for "{turnOff}". Turn it off there. Only "{helper}" needs it.</p>
      <Button class="wide" disabled={busy} onclick={() => mac && showFullDiskAccess(mac)}>Open Full Disk Access</Button>
    {/if}
    {#if allowed("automation") && access.disk}<p class="note">Replies use the chat’s service, including SMS and RCS. Your tool permissions decide when agents ask.</p>{/if}
    {#if !linked && (access.disk || access.contacts)}
      <Button class="wide" variant="primary" disabled={busy} onclick={() => mac && check(mac, "connect")}>Connect iMessage</Button>
    {:else if linked}
      <Button class="wide" variant="primary" disabled={busy} onclick={close}>Done</Button>
    {/if}
    {#if !linked && macs.length > 1}<Button class="wide" disabled={busy} onclick={() => list(false)}>Choose another Mac</Button>{/if}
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
