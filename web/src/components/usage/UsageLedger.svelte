<script lang="ts">
  import { usageWindowName } from "../../lib/usage/usageWindowGroups";
  import { untrack } from "svelte";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import { driverFor } from "../../lib/drivers/presentation";
  import { usageSourceColor, usageSourceLabel } from "../../lib/usage/usageProviders";
  import { usageIsNearlySpent } from "../../lib/conversation/usagePresentation";
  import { failureNote, limitHasReset, RESET_LIMIT, resetsIn, usageAccountName, type UsageAccount } from "../../lib/usage/usageAccounts";
  let { accounts, drivers, now }: {
    accounts: readonly UsageAccount[]; drivers: readonly DriverPresentation[] | undefined; now: number;
  } = $props();
  const UPDATED_SHOWS_MS = 1800;
  /** A near-white accent is for the dark ground only, so its bar takes the page's own ink. */
  function meterColor(key: string): string {
    const color = usageSourceColor(key, drivers);
    return /^#([ef].)\1\1$/i.test(color) ? "var(--tone-primary)" : color;
  }
  // An account that just answered draws its bars and numbers once at their value, and says
  // "Updated" for a moment. Both follow the server's own answer, never a timer of the page.
  let answered = $state<ReadonlySet<string>>(new Set());
  let updated = $state<ReadonlySet<string>>(new Set());
  const checking = new Map<string, boolean>();
  $effect(() => {
    const landed: UsageAccount[] = [];
    for (const account of accounts) {
      if (checking.get(account.account_key) === true && !account.checking) landed.push(account);
      checking.set(account.account_key, account.checking);
    }
    if (!landed.length) return;
    untrack(() => {
      answered = new Set([...answered, ...landed.map(account => account.account_key)]);
      const fine = landed.filter(account => account.failure === null).map(account => account.account_key);
      if (!fine.length) return;
      updated = new Set([...updated, ...fine]);
      setTimeout(() => updated = new Set([...updated].filter(key => !fine.includes(key))), UPDATED_SHOWS_MS);
    });
  });
</script>

<div class="ledger" data-usage-limits>
  {#each accounts as account (account.account_key)}
    {@const icon = driverFor(account.backend_key, drivers)?.icon}
    {@const { name, email } = usageAccountName(account)}
    {@const failure = failureNote(account, now)}
    {@const fresh = answered.has(account.account_key) && !account.checking}
    <section class="account" class:is-reading={account.checking} style:--account-color={meterColor(account.backend_key)}
      data-usage-account={account.backend_key} aria-busy={account.checking}>
      <div class="head">
        {#if icon}<img class="mark" src={icon.url} alt="" data-mono-mark={icon.monochrome || undefined} />{/if}
        <span class="provider">{usageSourceLabel(account.backend_key, drivers)}</span>
        {#if name}<span class="label" title={name}>{name}{#if email}<span class="email" title={email}>{email}</span>{/if}</span>{/if}
        {#if account.plan}<span class="plan">{account.plan}</span>{/if}
        {#if account.checking}
          <span class="state" aria-label="Checking" data-usage-account-state="checking"><span class="spinner"></span></span>
        {:else if failure}
          <span class="state is-failed" data-usage-account-state="failed">{failure}</span>
        {:else if updated.has(account.account_key)}
          <span class="state is-updated" data-usage-account-state="updated">Updated</span>
        {/if}
      </div>
      {#if account.observed_at === null && account.checking}
        <div class="window" data-usage-placeholder><span class="placeholder"></span><span class="meter"></span><span class="left">—</span><span class="reset"></span></div>
      {:else if account.observed_at === null || !account.windows.length}
        <p class="none">No figures for this account yet.</p>
      {:else}
        {#each account.windows as window (window.id)}
          {@const hasReset = limitHasReset(window.resets_at, now)}
          {@const left = hasReset ? 0 : window.remaining_percent}
          {@const reset = resetsIn(window.resets_at, now)}
          <div class="window" class:is-spent={!account.checking && !hasReset && usageIsNearlySpent(window.used_percent)} data-allowance-window={window.id}>
            <span class="window-label">{usageWindowName(window)}</span>
            <span class="meter" role="meter" aria-label={`${usageWindowName(window)} remaining`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={left} aria-valuetext={hasReset ? RESET_LIMIT.spoken : undefined}>
              {#if !account.checking}<span class="fill" class:is-new={fresh} style:width={`${left}%`}></span>{/if}
            </span>
            <span class="left"><span class:is-new={fresh}>{hasReset ? RESET_LIMIT.percent : `${left}% left`}</span></span>
            <span class="reset">{hasReset ? RESET_LIMIT.time : reset ? `resets ${reset}` : ""}</span>
          </div>
        {/each}
      {/if}
    </section>
  {:else}
    <p class="none empty">No account reports limits yet. Refresh to read them.</p>
  {/each}
</div>

<style>
  .ledger { background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); }
  .account { padding:var(--space-3) var(--page-card-pad) var(--space-2); min-width:0; }
  .account + .account { border-top:var(--border-hairline) solid var(--border-color); }
  .head { display:flex; align-items:center; gap:var(--space-2); min-width:0; min-height:28px; }
  .mark { width:16px; height:16px; flex:none; display:block; margin-right:2px; }
  .provider { font-weight:var(--weight-page-section); color:var(--tone-strong); white-space:nowrap; }
  .email { display:block; font-size:var(--type-small); overflow:hidden; text-overflow:ellipsis; }
  .label { color:var(--tone-tertiary); font-size:var(--type-row); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
  .plan { color:var(--tone-tertiary); font-size:var(--type-small); white-space:nowrap; }
  .state { margin-left:auto; padding-left:var(--space-3); flex:none; display:flex; align-items:center; gap:var(--space-2); font-size:var(--type-small); color:var(--tone-tertiary); white-space:nowrap; }
  .state.is-failed { color:var(--accent-error); white-space:normal; text-align:right; flex:0 1 auto; }
  .state.is-updated { --usage-updated-stay: 1.2s; animation:usage-fade var(--timing-colour-duration) var(--timing-ease) var(--usage-updated-stay) forwards; }
  @keyframes usage-fade { to { opacity:0; } }
  .spinner { width:12px; height:12px; border-radius:50%; border:1.5px solid var(--border-color); border-top-color:var(--tone-secondary); animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }

  .window { display:grid; grid-template-columns:minmax(0,184px) minmax(0,1fr) 76px 96px; align-items:center; gap:var(--space-4); min-height:32px; padding-left:26px; font-size:var(--type-row); }
  .window-label { color:var(--tone-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .left { text-align:right; color:var(--tone-strong); font-weight:500; font-variant-numeric:tabular-nums; white-space:nowrap; transition:color var(--motion-fast) var(--motion-ease); }
  .reset { text-align:right; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; white-space:nowrap; }
  .is-spent .left { color:var(--accent-error); }
  .none { margin:0; padding:var(--space-1) 0 var(--space-2) 26px; color:var(--tone-tertiary); font-size:var(--type-row); }
  .none.empty { padding:var(--space-3) var(--page-card-pad); }

  .meter { position:relative; display:block; height:4px; border-radius:var(--radius-pill); background:var(--surface-recessed); overflow:hidden; }
  .fill { position:absolute; inset:0 auto 0 0; border-radius:inherit; background:var(--account-color); }
  .is-spent .fill { background:var(--accent-error); }
  .fill.is-new { animation:usage-appear var(--timing-move-duration) var(--timing-ease); }
  @keyframes usage-appear { from { opacity:0; } }
  .is-reading .meter::after { content:""; position:absolute; inset:0; width:36%; background:linear-gradient(90deg, transparent, rgb(var(--lift-rgb) / 16%), transparent); animation:usage-sweep 1.2s var(--motion-ease) infinite; }
  @keyframes usage-sweep { from { transform:translateX(-100%); } to { transform:translateX(280%); } }
  .is-reading .left { color:var(--tone-tertiary); }
  .left .is-new { display:inline-block; animation:usage-land var(--timing-colour-duration) var(--timing-ease); }
  @keyframes usage-land { from { opacity:0; transform:translateY(3px); } }
  .placeholder { display:block; width:64px; height:10px; border-radius:var(--radius-sm); background:var(--surface-raised); }
  @media (prefers-reduced-motion: reduce) {
    .spinner, .is-reading .meter::after, .fill.is-new, .left .is-new { animation:none; }
  }

  @media (max-width:640px) {
    .account { padding-inline:var(--space-4); }
    .head { flex-wrap:wrap; row-gap:0; }
    .state.is-failed { flex-basis:100%; margin-left:26px; padding-left:0; text-align:left; }
    .window { grid-template-columns:minmax(0,1fr) 56px 68px; grid-template-rows:auto auto; column-gap:var(--space-3); row-gap:0; padding:var(--space-1) 0; }
    .window-label { grid-column:1; grid-row:1; }
    .reset { grid-column:1; grid-row:2; text-align:left; }
    .window .meter { grid-column:2; grid-row:1 / span 2; }
    .left { grid-column:3; grid-row:1 / span 2; }
    .none { padding-left:0; }
  }
</style>
