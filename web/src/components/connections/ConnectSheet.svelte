<script lang="ts">
  import { isAppProtocol } from "../../../../server/shared/appAddress";
  import MessagesSetup from "./MessagesSetup.svelte";
  import { IMESSAGE, PERSONAL_WHATSAPP, message_service } from "../../../../server/shared/message_replies";
  import { renderSVG } from "uqr";
  import { onDestroy, tick } from "svelte";
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import type { ConnectStarted, ConnectWay, ServiceSetup, SetupField, SetupStep } from "../../../../server/shared/connections";
  import { attemptProblem, CONNECT_EVENT, connectWithKey, readAttempt, readSetup, startSignIn, type ConnectRequest } from "../../lib/connections/connect";
  import { move, release } from "../../lib/motion/engine";
  import { closeDialog, dialogClosing, openDialog } from "../../lib/motion/presence";
  import { closesWithBack } from "../../lib/pageMove/travel.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import CopyLine from "./CopyLine.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* The one sheet that connects a service, or signs one account in again. It opens on CONNECT_EVENT. */
  const POLL_MS = 1500;
  const DOES: Record<string, string> = {
    whatsapp_personal: "Link your own account to read chats and send messages.",
    gmail: "Read, write and send email", googlecontacts: "Read and change contacts", googlecalendar: "Read and add events", googledrive: "Read and save files", notion: "Read and edit pages",
    slack: "Read and send messages", github: "Read and change your code", posthog: "Read product numbers", resend: "Send email", stripe: "Read payments and customers",
  };
  type Way = ConnectWay | "address";
  const queryClient = useQueryClient();
  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let body: HTMLElement;
  let request = $state.raw<ConnectRequest | null>(null);
  let ways = $state.raw<Way[]>([]);
  let way = $state<Way>("sign_in");
  let setup = $state.raw<ServiceSetup | null>(null);
  let phase = $state<"reading" | "form" | "busy" | "waiting" | "done">("form");
  /** GitHub shows no page of ours. The person types this there. */
  let userCode = $state<string | null>(null);
  let error = $state<string | null>(null);
  /** The read of the service failed, so there is no form yet. */
  let unread = $state(false);
  let step = $state(0);
  let newGoogle = $state(false);
  let address = $state("");
  let customHeader = $state<string | null>(null);
  let connectedHost = $state("");
  let connectedAccount = $state<string | null>(null);
  let entered = $state<Record<string, string>>({});
  let pageUrl = $state("");
  /** Each opening, closing and new sign-in ends the answers of the one before. */
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const again = $derived(request?.account !== undefined);
  const added = $derived(request?.service === null || request?.service.startsWith("mcp:") === true);
  const name = $derived(phase === "done" && request?.service === null ? connectedHost : request?.name ?? "");
  /** The person signed in with a different account, so the account that stopped still needs its sign-in. */
  const other = $derived(phase === "done" && request?.account && connectedAccount && connectedAccount !== request.account.account_id ? connectedAccount : null);
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: other !== null }));
  const title = $derived(other ? "A different account is connected" : phase === "done" ? (again ? `${name} works again` : `${name} is connected`)
    : request?.service === IMESSAGE && (connectedAccount || again) ? "iMessage"
    : again ? `Sign in to ${name} again` : request?.service === null ? "Something else" : `Connect ${name}`);
  const line = $derived(other ? `${accounts.data?.accounts.find(item => item.account_id === other)?.name ?? "Another account"} is connected now. ${request?.account?.name ?? "The first one"} still needs a sign-in.`
    : request?.service === IMESSAGE ? "All your agents can read what you allow, also what other people wrote to you."
    : phase === "done" && message_service(request?.service ?? "") ? "Ask an agent to read a chat or write a reply. Your permissions in Connections control when agents ask before sending."
    : phase === "done" ? "All your agents can use it." : again ? request?.account?.name ?? ""
    : request?.service === null ? "Paste its MCP address" : DOES[request?.service ?? ""] ?? "For all your agents");
  const keyWay = $derived(added ? { auth_type: "api_key" as const, fields: [{ key: "apiKey", label: request?.keyOptional ? "Key, if it needs one" : "Key", input_type: "password", required: !request?.keyOptional, secret: true, placeholder: null, description: null }] }
    : setup?.key_ways[0]);
  const keyPage = $derived(keyWay?.fields.map(field => field.description?.match(/https:\/\/[^\s"'<>)]+[^\s"'<>).,;:]/)?.[0]).find(Boolean));
  /** A saved setup signs in, and a new account can still bring its own. */
  const usesSavedSetup = $derived(way === "sign_in" && !again && !!setup?.saved_setups.length && ways.includes("service_setup"));
  const otherWay = $derived(ways.filter(item => !usesSavedSetup || item !== "service_setup").slice(0, 2).find(item => item !== way));
  const steps = $derived(setup?.steps ?? []);
  const ready = (fields: readonly SetupField[]) => fields.every(field => !field.required || entered[field.key]?.trim());

  /** Changes what the sheet shows. Its height moves from the old size to the new one. */
  async function change(next: () => void): Promise<void> {
    const from = body.offsetHeight;
    next();
    await tick();
    if (!dialog.open) return;
    release(body);
    const to = body.offsetHeight;
    if (Math.abs(to - from) > 1) void move(body, { height: to }, "move", { from: { height: from } }).finished.then(() => release(body));
  }
  function open(next: ConnectRequest): void {
    turn += 1;
    clearTimeout(timer);
    request = next;
    step = 0; newGoogle = false; address = next.mcpAddress ?? ""; customHeader = next.headerName ?? null; entered = {}; error = null; setup = null; ways = []; unread = false; userCode = null; connectedAccount = null;
    openDialog(dialog);
    dialog.focus({ preventScroll: true });
    void read();
  }
  async function read(): Promise<void> {
    const mine = turn;
    const { service, account } = request!;
    unread = false;
    error = null;
    if (service === IMESSAGE) { phase = "form"; return; }
    if (service === null || service.startsWith("mcp:")) {
      ways = [service === null ? "address" : "sign_in", "key"];
      way = request?.initialWay === "key" ? "key" : account && account.auth_type !== "oauth2" ? "key" : ways[0]!;
      phase = "form";
      return;
    }
    phase = "reading";
    try {
      const [catalog, found] = await Promise.all([queryClient.ensureQueryData(queries.connectionCatalog()), readSetup(service)]);
      if (mine !== turn) return;
      const listed: Way[] = (catalog.byId.get(service)?.ways ?? []).filter(item => item !== "key" || !request?.withoutKey);
      // An account keeps the setup that it started with. Regular Staff also uses a saved one for the next account, except at Google.
      if (account?.auth_type === "oauth2" || (found.saved_setups.length && listed.includes("service_setup"))) listed.unshift("sign_in");
      const byKey = account && !request?.withoutKey && !["oauth2", "short_code"].includes(account.auth_type);
      const first = byKey ? "key" : listed[0] ?? "key";
      if (first === "github" || service === PERSONAL_WHATSAPP) { setup = found; ways = [...new Set(listed)]; way = first; void showCode(); return; }
      void change(() => {
        setup = found;
        ways = [...new Set(listed)];
        way = first;
        phase = "form";
      });
    } catch (problem) {
      if (mine !== turn) return;
      void change(() => { phase = "form"; unread = true; error = connectionProblem(problem); });
    }
  }
  function close(): void {
    turn += 1;
    clearTimeout(timer);
    void closeDialog(dialog);
  }
  function finish(accountId: string | null): void {
    connectedAccount = accountId;
    if (request?.service === null) connectedHost = new URL(address.trim()).host;
    request?.onconnected?.(connectedAccount);
    phase = "done"; entered = {}; pageUrl = ""; userCode = null;
  }

  const target = () => ({
    ...(request!.service === null ? { mcp_address: address.trim() } : { service: request!.service }),
    ...(request!.found ? { found: request!.found } : {}),
    ...(request!.account ? { account_id: request!.account.account_id } : {}),
  });
  const filled = (fields: readonly SetupField[]) =>
    Object.fromEntries(fields.flatMap(({ key }) => entered[key]?.trim() ? [[key, entered[key].trim()]] : []));

  async function signIn(from: { client?: Record<string, string>; setup_of?: string } = {}): Promise<void> {
    const mine = ++turn;
    phase = "busy";
    error = null;
    // A browser opens a page only on the press itself. The Mac app opens it outside, and needs its address first.
    const inApp = isAppProtocol(location.protocol);
    const page = inApp ? null : window.open("", "_blank");
    if (page) page.opener = null;
    try {
      const started = await startSignIn({ ...target(), ...from });
      if (mine !== turn) { page?.close(); return; }
      if (page) page.location.href = started.sign_in_url;
      else if (inApp) window.open(started.sign_in_url);
      void change(() => { pageUrl = started.sign_in_url; phase = "waiting"; });
      timer = setTimeout(() => void follow(started, mine), POLL_MS);
    } catch (problem) {
      page?.close();
      if (mine !== turn) return;
      const setupWay = ways.find(item => item === "google" || item === "service_setup");
      // A restore without its key loses the saved setup, so the person gives it again.
      void change(() => { phase = "form"; error = connectionProblem(problem); if (again && way === "sign_in" && setupWay) way = setupWay; });
    }
  }
  /** The code is the first thing on the sheet, and its page opens on the press of the person. */
  async function showCode(): Promise<void> {
    const mine = ++turn;
    clearTimeout(timer);
    phase = "reading";
    error = null;
    try {
      const started = await startSignIn(target());
      if (mine !== turn) return;
      void change(() => { userCode = started.user_code ?? null; pageUrl = started.sign_in_url; phase = "waiting"; });
      timer = setTimeout(() => void follow(started, mine), POLL_MS);
    } catch (problem) {
      if (mine === turn) void change(() => { phase = "form"; error = connectionProblem(problem); });
    }
  }
  function useWay(next: Way): void {
    turn += 1;
    clearTimeout(timer);
    void change(() => { way = next; phase = "form"; error = null; entered = {}; userCode = null; });
    if (next === "github") void showCode();
  }
  async function follow(started: ConnectStarted, mine: number): Promise<void> {
    const read = await readAttempt(started.attempt_id).catch(() => null);
    if (mine !== turn) return;
    // The home says itself when the time is over. If it does not answer, the sheet says it.
    const over = Date.now() / 1000 >= started.expires_at;
    const attempt = read ?? { state: over ? "timed_out" as const : "waiting" as const, message: undefined };
    if (attempt.state === "waiting") { timer = setTimeout(() => void follow(started, mine), POLL_MS); return; }
    void change(() => {
      if (attempt.state === "connected") finish(attempt.account_id); else phase = "form";
      error = attemptProblem(attempt);
    });
  }
  async function saveKey(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!keyWay || !ready(keyWay.fields) || phase === "busy") return;
    const mine = ++turn;
    phase = "busy";
    error = null;
    try {
      const headerName = added && customHeader !== null ? customHeader.trim() : "";
      const { account_id } = await connectWithKey({
        ...target(),
        auth_type: keyWay.auth_type,
        fields: filled(keyWay.fields),
        ...(headerName ? { header_name: headerName } : {}),
      });
      if (mine === turn) void change(() => finish(account_id));
    } catch (problem) {
      if (mine === turn) void change(() => { phase = "form"; error = connectionProblem(problem); });
    }
  }
  $effect(() => {
    const listener = (event: Event) => open((event as CustomEvent<ConnectRequest>).detail);
    window.addEventListener(CONNECT_EVENT, listener);
    return () => window.removeEventListener(CONNECT_EVENT, listener);
  });
  onDestroy(() => { turn += 1; clearTimeout(timer); });
  function escape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !dialog.open || event.defaultPrevented) return;
    event.preventDefault();
    if (!dialogClosing(dialog)) close();
  }
</script>

<svelte:window onkeydown={escape} />

{#snippet field(item: SetupField)}
  {#if item.input_type === "textarea"}
    <textarea class="settings-input" rows="4" aria-label={item.label} placeholder={item.placeholder ?? item.label} title={item.label} autocomplete="off" spellcheck="false" bind:value={entered[item.key]}></textarea>
  {:else}
    <label class="settings-field">{item.label}<input class="settings-input" type={item.secret ? "password" : "text"} placeholder={item.placeholder ?? ""} autocomplete="off" spellcheck="false" bind:value={entered[item.key]} /></label>
  {/if}
{/snippet}
{#snippet marked(text: string)}{#each text.split("**") as part, index}{#if index % 2}<b>{part}</b>{:else}{part}{/if}{/each}{/snippet}
{#snippet setupStep({ text, page, copy, after_copy, fields, help }: SetupStep)}
  <div class="form">
    <p>{@render marked(text)}</p>
    {#if page}<div><Button href={page.address} target="_blank" rel="noopener noreferrer">{page.label} ↗</Button></div>{/if}
    {#if copy}<CopyLine text={copy} label="Return address" />{/if}
    {#if after_copy}<p>{@render marked(after_copy)}</p>{/if}
    {#if fields}{#each setup?.client_fields ?? [] as item (item.key)}{@render field(item)}{/each}{/if}
    {#if help}<small class="help">{help}</small>{/if}
  </div>
{/snippet}
{#snippet signInKey(label: string, from: Parameters<typeof signIn>[0], disabled = false)}
  <Button variant="primary" class="wide" disabled={disabled || phase === "busy"} onclick={() => void signIn(from)}>{phase === "busy" ? "Opening…" : error ? "Try again" : label}</Button>
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} {@attach closesWithBack} class="connect-sheet" aria-labelledby={heading} tabindex="-1" data-connect-sheet data-connect-phase={phase}
  oncancel={event => { event.preventDefault(); close(); }} onclose={() => { if (!dialog.open) { entered = {}; pageUrl = ""; address = ""; } }}
  onclick={event => { if (event.target === dialog) close(); }}>
  <div class="body" bind:this={body}>
    {#if request}
      <button type="button" class="close disclosure-row" aria-label="Close" onclick={close}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      <div class="hero">
        <span class="plate">{#if request.service === null}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg>{:else}<ServiceIcon service={request.service} name={request.name} size={36} />{/if}</span>
        <h2 id={heading}>{title}</h2>
        {#if line}<span>{line}</span>{/if}
      </div>
      {#if error}<p class="error" role="alert">{error}</p>
      {:else if request.note && phase === "form"}<p class="center">{request.note}</p>{/if}
      {#if phase === "done"}
        {#if connectedAccount && request.connected}{@render request.connected(connectedAccount)}{/if}
        <Button variant="primary" class="wide" onclick={close}>Done</Button>
      {:else if request.service === IMESSAGE}
        {#key request}<MessagesSetup {request} {close} connected={id => { connectedAccount = id; request?.onconnected?.(connectedAccount); }} />{/key}
      {:else if phase === "reading"}
        <RowSkeletons rows={1} label="Loading…" />
      {:else if unread}
        <Button class="wide" onclick={() => void read()}>Try again</Button>
      {:else if phase === "waiting" && userCode && request.service === PERSONAL_WHATSAPP}
        <img class="qr" alt="Scan this code in WhatsApp" src={"data:image/svg+xml," + encodeURIComponent(renderSVG(userCode, { border: 4 }))} />
        <p class="code-line">On your phone, open WhatsApp → Linked devices → Link a device. Scan this code.</p>
        <p class="privacy">This links the whole account. Agents with access can read chat history and groups. WhatsApp can restrict accounts that use unofficial apps.</p>
      {:else if phase === "waiting" && userCode}
        <p class="code-line">Type this code on GitHub</p>
        <CopyLine text={userCode} label="Code" large />
        <Button variant="primary" class="wide code-page" href={pageUrl} target="_blank" rel="noopener noreferrer">Open GitHub ↗</Button>
      {:else if phase === "waiting"}
        <p class="waiting" role="status"><span class="spin" aria-hidden="true"></span>Approve on the page of the service.</p>
        <Button class="wide" href={pageUrl} target="_blank" rel="noopener noreferrer">Open the page again ↗</Button>
      {:else if way === "google"}
        {#if setup && setup.saved_setups.length > 0 && !newGoogle}
          <div class="form">
            {#each steps.filter(item => item.for_saved_setup) as api}{@render setupStep(api)}{/each}
            {#each setup.saved_setups as saved (saved.account_id)}{@render signInKey(saved.name ? `Sign in as ${saved.name}` : "Sign in with Google", { setup_of: saved.account_id })}{/each}
            <Button class="wide" onclick={() => void change(() => { newGoogle = true; error = null; })}>Use another Google account</Button>
          </div>
        {:else if setup?.setup_problem}
          <p class="center">{setup.setup_problem}</p>
        {:else}
          <div class="dots" role="img" aria-label={`Step ${step + 1} of ${steps.length}`}>{#each steps as _, dot (dot)}<i class:on={dot <= step}></i>{/each}</div>
          <div class="step">{@render setupStep(steps[step]!)}</div>
          <div class="between">
            {#if step > 0}<Button variant="ghost" onclick={() => void change(() => { step -= 1; })}>Back</Button>{:else}<small>Once for each Google account</small>{/if}
            {#if step < steps.length - 1}<Button variant="primary" disabled={steps[step]!.fields && !ready(setup?.client_fields ?? [])} onclick={() => void change(() => { step += 1; })}>Next</Button>
            {:else}<Button variant="primary" disabled={phase === "busy" || !ready(setup?.client_fields ?? [])} onclick={() => void signIn({ client: filled(setup?.client_fields ?? []) })}>{phase === "busy" ? "Opening…" : error ? "Try again" : "Sign in with Google"}</Button>{/if}
          </div>
        {/if}
      {:else if way === "github" || request.service === PERSONAL_WHATSAPP}
        <Button variant="primary" class="wide" onclick={() => void showCode()}>{error ? "Try again" : "Get a code"}</Button>
      {:else if way === "service_setup"}
        <div class="form">
          {#each steps as own}{@render setupStep(own)}{/each}
          {@render signInKey(`Sign in with ${name}`, { client: filled(setup?.client_fields ?? []) }, !ready(setup?.client_fields ?? []))}
        </div>
      {:else if way === "key"}
        <form class="form" onsubmit={saveKey}>
          {#if request.service === null}<label class="settings-field">MCP address<input class="settings-input" type="url" placeholder="https://" autocomplete="off" spellcheck="false" bind:value={address} /></label>{/if}
          {#if added && customHeader !== null}
            <label class="settings-field">Header name<input class="settings-input" type="text" placeholder="X-API-Key" autocomplete="off" spellcheck="false" bind:value={customHeader} /></label>
          {/if}
          {#if keyPage}<Button class="wide" href={keyPage} target="_blank" rel="noopener noreferrer">Get a key from {name} ↗</Button>{/if}
          {#each keyWay?.fields ?? [] as item (item.key)}{@render field(item)}{/each}
          {#if added}
            <button type="button" class="other" onclick={() => void change(() => { customHeader = customHeader === null ? "" : null; })}>{customHeader === null ? "Another header" : "The usual header"}</button>
          {/if}
          <button type="submit" class="button button--primary wide" disabled={phase === "busy" || !ready(keyWay?.fields ?? []) || (request.service === null && !address.trim()) || (added && customHeader !== null && !customHeader.trim())}>{phase === "busy" ? "Checking…" : error ? "Try again" : "Connect"}</button>
        </form>
      {:else if way === "address"}
        <form class="form" onsubmit={event => { event.preventDefault(); if (address.trim() && phase !== "busy") void signIn(); }}>
          <label class="settings-field">MCP address<input class="settings-input" type="url" placeholder="https://" autocomplete="off" spellcheck="false" bind:value={address} /></label>
          <button type="submit" class="button button--primary wide" disabled={phase === "busy" || !address.trim()}>{phase === "busy" ? "Opening…" : error ? "Try again" : "Continue"}</button>
        </form>
      {:else}
        <div class="form">
          {@render signInKey(`Sign in with ${name}`, {})}
          {#if usesSavedSetup}<Button class="wide" disabled={phase === "busy"} onclick={() => useWay("service_setup")}>Use another ID and secret</Button>{/if}
        </div>
      {/if}
      {#if otherWay && (phase === "form" || userCode) && !unread}
        <button type="button" class="other" onclick={() => useWay(otherWay)}>{otherWay === "key" ? "Use a key instead" : way === "sign_in" ? "Use your own ID and secret" : "Sign in instead"}</button>
      {/if}
    {/if}
  </div>
</dialog>

<style>
  .qr { display:block; width:min(100%, 248px); aspect-ratio:1; margin:0 auto var(--space-3); border-radius:var(--radius-lg); background:white; }
  .privacy { text-align:center; font-size:var(--type-small); line-height:1.45; color:var(--tone-secondary); margin:0; }
  .connect-sheet { width:420px; max-width:calc(100% - 2 * var(--space-4)); max-height:calc(100% - 2 * var(--space-4)); margin:auto; padding:0; overflow-x:clip; overflow-y:auto; border:0; border-radius:16px; background:var(--surface-rail); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .connect-sheet:focus { outline:0; }
  .connect-sheet::backdrop { background:var(--scrim); }
  .body { position:relative; box-sizing:border-box; padding:var(--space-5); overflow:clip; }
  .close { position:absolute; z-index:1; top:12px; right:12px; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); cursor:pointer; }
  svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; }
  .hero { display:flex; flex-direction:column; align-items:center; gap:var(--space-1); margin-bottom:20px; text-align:center; font-size:var(--type-row); color:var(--tone-tertiary); overflow-wrap:anywhere; }
  .plate { display:grid; place-items:center; width:56px; height:56px; margin-bottom:10px; border-radius:14px; background:var(--surface-input); }
  .plate svg { width:28px; height:28px; stroke-width:1.5; }
  h2 { margin:0; font-size:17px; line-height:24px; font-weight:600; color:var(--tone-strong); }
  p { margin:0 0 var(--space-3); font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); }
  .error { color:var(--accent-error); text-align:center; overflow-wrap:anywhere; }
  .form { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); }
  .form p { margin:0; }
  .body :global(.wide) { width:100%; justify-content:center; min-height:36px; }
  .body .settings-input { background:var(--surface-recessed); font-style:normal; }
  .form b { font-weight:600; color:var(--tone-strong); }
  .help { font-size:var(--type-small); line-height:1.5; color:var(--tone-tertiary); }
  .code-line, .center { text-align:center; }
  .body :global(.code-page) { margin-top:var(--space-3); }
  .dots { display:flex; justify-content:center; gap:5px; margin-bottom:var(--space-4); }
  .dots i { width:22px; height:3px; border-radius:2px; background:var(--surface-input); transition:background-color var(--motion-base) var(--motion-ease); }
  .dots i.on { background:var(--tone-strong); }
  .step { min-height:112px; }
  .between { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); margin-top:var(--space-4); }
  .between small { font-size:var(--type-small); color:var(--tone-tertiary); }
  .waiting { display:flex; align-items:center; justify-content:center; gap:var(--space-2); }
  .spin { flex:none; width:14px; height:14px; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .other { display:block; width:100%; margin-top:var(--space-3); padding:var(--space-1); border:0; background:none; color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); text-align:center; cursor:pointer; transition:color var(--motion-base) var(--motion-ease); }
  .other:hover { color:var(--tone-strong); }
  @media (max-width:720px) { .connect-sheet { width:100%; max-width:100%; max-height:92%; margin:auto 0 0; border-radius:18px 18px 0 0; } .body { padding-bottom:calc(var(--space-5) + env(safe-area-inset-bottom)); } .close { width:36px; height:36px; } .body :global(.wide) { min-height:44px; } }
  @media (prefers-reduced-motion:reduce) { .spin { animation:none; } .dots i, .other { transition:none; } }
</style>
