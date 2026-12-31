<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { copyToClipboard } from "../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import { attemptProblem, readAttempt, startSignIn } from "../../lib/connections/connect";
  import type { SetupStep } from "../../lib/cloud/setupSteps";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";

  /* A sign-in with a code that the person types on the page of the service. */
  let { step, email: known, change, ondone }: {
    step: Extract<SetupStep, { kind: "code" }>;
    /** Fills the field of a service that wants an email address. */
    email: string;
    /** Changes what the sheet shows, with a smooth height. */
    change: (next: () => void) => void;
    ondone: () => void;
  } = $props();
  const POLL_MS = 1500;
  // svelte-ignore state_referenced_locally
  let email = $state(step.account ?? known);
  let started = $state.raw<{ code: string; page: string } | null>(null);
  let busy = $state(false);
  let opened = $state(false);
  let error = $state<string | null>(null);
  let copied = $state(false);
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function start(): Promise<void> {
    if (busy || (step.email && !email.trim())) return;
    const mine = ++turn;
    clearTimeout(timer);
    busy = true;
    try {
      const { attempt_id, sign_in_url, user_code } = await startSignIn({ service: step.key, ...(step.email ? { client: { email: email.trim() } } : step.account_id ? { account_id: step.account_id } : {}) });
      if (mine !== turn) return;
      change(() => { started = { code: user_code ?? "", page: sign_in_url }; busy = false; opened = false; if (step.email) error = null; });
      timer = setTimeout(() => void follow(attempt_id, mine), POLL_MS);
    } catch (problem) {
      if (mine === turn) change(() => { busy = false; started = null; error = errorMessage(problem); });
    }
  }
  async function follow(attemptId: string, mine: number): Promise<void> {
    const attempt = await readAttempt(attemptId).catch(() => null);
    if (mine !== turn) return;
    if (attempt === null || attempt.state === "waiting") { timer = setTimeout(() => void follow(attemptId, mine), POLL_MS); return; }
    if (attempt.state === "connected") return ondone();
    // A code works once. Without a field to fill in, the next code comes by itself, below the reason.
    change(() => { error = attemptProblem(attempt); started = null; });
    if (!step.email && attempt.state !== "failed") void start();
  }
  async function copy(): Promise<void> {
    copied = await copyToClipboard(started?.code ?? "");
    if (copied) setTimeout(() => { copied = false; }, COPIED_MARK_MS);
  }
  onMount(() => { if (!step.email) void start(); });
  onDestroy(() => { turn += 1; clearTimeout(timer); });
</script>

{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if started}
  <p>Type this code on the page of {step.name}.</p>
  <div class="code"><b aria-label="Code">{started.code}</b><Button variant="ghost" onclick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button></div>
  {#if opened}<p class="waiting" role="status"><span class="spin" aria-hidden="true"></span>Waiting for {step.name}</p>{/if}
  <Button variant={opened ? "secondary" : "primary"} class="wide" href={started.page} target="_blank" rel="noopener noreferrer" onclick={() => change(() => { opened = true; error = null; })}>{opened ? "Open the page again" : `Open ${step.name}`} ↗</Button>
{:else if step.email}
  <form onsubmit={event => { event.preventDefault(); void start(); }}>
    <label class="settings-field">Email<input class="settings-input" type="email" required autocomplete="email" spellcheck="false" placeholder="you@example.com" bind:value={email} /></label>
    <button type="submit" class="button button--primary wide" disabled={busy || !email.trim()}>{error ? "Try again" : "Continue"}</button>
  </form>
  <small>You pay {step.name} for what you use. No account yet? You make one there.</small>
{:else}
  <Button variant="primary" class="wide" disabled={busy} onclick={() => void start()}>{busy ? "Opening…" : "Try again"}</Button>
{/if}

<style>
  .code { display:flex; align-items:center; justify-content:center; gap:var(--space-3); margin:0 0 var(--space-3); padding:var(--space-3); border-radius:var(--radius-md); background:var(--surface-recessed); }
  .code b { font-family:var(--font-mono); font-size:1.75rem; line-height:1.2; font-weight:600; letter-spacing:.08em; color:var(--tone-strong); user-select:all; }
  .waiting { display:flex; align-items:center; justify-content:center; gap:var(--space-2); }
  .spin { flex:none; width:14px; height:14px; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (prefers-reduced-motion:reduce) { .spin { animation:none; } }
</style>
