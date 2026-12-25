<script lang="ts">
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import type { AgentAccessResponse } from "../../../../server/agent_access/contracts";
  import Button from "../Button.svelte";
  import SegmentedControl from "../SegmentedControl.svelte";
  import { copyToClipboard } from "../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { afterTheChange, hasAChoice, isMixed, missingSandboxText, type AgentProgramSettings, type ProgramAccess } from "../../lib/settings/agentPrograms";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* One choice for each agent program: a question before it leaves its own folder, or full access. */
  const access = createQuery(() => queries.agentAccess());
  const drivers = createQuery(() => queries.drivers());
  const client = useQueryClient();

  let chosen = $state<Record<string, ProgramAccess>>({});
  let said = $state<Record<string, string | null>>({});
  let failed = $state<Record<string, string>>({});
  let attempts = 0;
  const latest: Record<string, number> = {};
  let showsRest = $state(false);
  let copied = $state<string | null>(null);

  const programs = $derived((access.data?.programs ?? []).map(program => ({ ...program, access: chosen[program.program] ?? program.access })));
  const installed = $derived(programs.filter(program => program.installed));
  const rest = $derived(programs.filter(program => !program.installed));
  const icons = $derived(new Map(drivers.data?.drivers.map(driver => [driver.driver_kind, driver.icon])));

  async function choose(next: Record<string, ProgramAccess>): Promise<void> {
    const names = Object.keys(next);
    if (names.length === 0) return;
    const attempt = ++attempts;
    // Only the latest press of a program may move its row.
    const mine = () => names.filter(name => latest[name] === attempt);
    for (const name of names) { latest[name] = attempt; chosen[name] = next[name]!; delete failed[name]; }
    said = {};
    try {
      const saved = await mutateJson<AgentAccessResponse>("/api/agent-access", { method: "PUT", body: { programs: next } });
      const settled = mine();
      await client.cancelQueries({ queryKey: queries.agentAccess().queryKey });
      client.setQueryData(queries.agentAccess().queryKey, held => held && { ...held, body: saved });
      for (const program of saved.programs)
        if (settled.includes(program.program)) { said[program.program] = afterTheChange(program); delete chosen[program.program]; }
    } catch (error) {
      for (const name of mine()) { delete chosen[name]; failed[name] = saveFailureText(error, "Could not save. Regular Staff did not change this program."); }
    }
  }
  const askFirst = () => choose(Object.fromEntries(installed.filter(program => hasAChoice(program) && program.access === "full").map(({ program }) => [program, "ask_first"] as const)));
  async function copy(command: string): Promise<void> {
    if (!(await copyToClipboard(command))) return;
    copied = command;
    setTimeout(() => { if (copied === command) copied = null; }, COPIED_MARK_MS);
  }
</script>

{#snippet row(program: AgentProgramSettings)}
  {@const icon = icons.get(program.program)}
  {@const words = program.access === "full" && hasAChoice(program) ? null : program.without_full_access}
  {@const missing = program.access === "ask_first" ? program.missing_sandbox : []}
  {@const note = said[program.program]}
  {#snippet lead()}{#if icon}<img class="program-mark" src={icon.url} alt="" data-mono-mark={icon.monochrome || undefined} />{/if}{/snippet}
  {#snippet description()}
    {words ?? ""}
    {#each missing as sandbox (sandbox.computer)}
      <span class="program-note program-sandbox"><span>{missingSandboxText(sandbox)}</span>
        {#if sandbox.install_command}<Button variant="ghost" onclick={() => void copy(sandbox.install_command!)}>{copied === sandbox.install_command ? "Copied" : "Copy install command"}</Button>{/if}
      </span>
    {/each}
    <span class="program-note" role="status">{note ?? ""}</span>
  {/snippet}
  {#snippet control()}
    <SegmentedControl name={`access-${program.program}`} label={program.label}
      options={[{ value: "ask_first", label: program.choice === "skip" ? "Skip" : "Ask first" }, { value: "full", label: "Full access" }]}
      bind:value={() => program.access, next => { if (next !== program.access) void choose({ [program.program]: next as ProgramAccess }); }} />
  {/snippet}
  <SettingsRow label={program.label} {lead} stack={hasAChoice(program)} rowId={`agents:program:${program.program}`} error={failed[program.program] ?? null}
    description={words || missing.length || note ? description : undefined}
    value={hasAChoice(program) ? undefined : { quiet: program.choice === "always_full" ? "Always full access" : "Always asks" }}
    control={hasAChoice(program) ? control : undefined} />
{/snippet}

<SettingsRead title="Agent programs" first={false} error={access.error} hasData={access.data !== undefined} onRetry={() => access.refetch()}
  loadingText="Loading agent programs…" failure="Could not read the agent programs." rows={3} switches>
  <SettingsSection title="Agent programs" note="Ask first shows you what an agent wants to do and stops mistakes. It is not a wall. Full access: no questions.">
    {#each installed as program (program.program)}{@render row(program)}{/each}
    {#if rest.length}
      <button type="button" class="program-rest" aria-expanded={showsRest} data-settings-row="agents:programs-not-installed" onclick={() => (showsRest = !showsRest)}>
        <span>Not installed</span><span class="program-count">{rest.length} {rest.length === 1 ? "program" : "programs"}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5.5 6.5 6.5L9 18.5" /></svg>
      </button>
      {#if showsRest}{#each rest as program (program.program)}{@render row(program)}{/each}{/if}
    {/if}
  </SettingsSection>
  {#if isMixed(installed)}
    <div class="program-mixed"><span>An agent that asks first can give work to a program with full access.</span><Button variant="ghost" onclick={() => void askFirst()}>Set all to Ask first</Button></div>
  {/if}
</SettingsRead>

<style>
  .program-mark { width:18px; height:18px; object-fit:contain; }
  .program-note { display:block; color:var(--tone-secondary); }
  .program-note:empty { display:none; }
  .program-sandbox { display:flex; flex-wrap:wrap; align-items:center; column-gap:var(--space-2); margin-top:var(--space-1); }
  .program-note :global(.button) { margin-left:calc(-1 * var(--button-pad-x)); }
  .program-rest { position:relative; display:flex; align-items:center; gap:var(--space-4); width:100%; min-height:54px; padding:var(--space-3) var(--page-card-pad); border:0; background:none; color:var(--tone-primary); font:inherit; font-size:var(--type-body); text-align:left; cursor:pointer; --focus-offset:calc(-1 * var(--focus-width)); }
  .program-rest::before { content:""; position:absolute; top:0; left:var(--page-card-pad); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); }
  .program-rest:first-child::before { display:none; }
  .program-rest > :first-child { flex:1; }
  .program-count { color:var(--tone-tertiary); font-size:var(--type-row); }
  .program-rest svg { flex:none; width:14px; height:14px; margin-left:-6px; color:var(--tone-faint); transform:rotate(90deg); transition:transform var(--motion-fast) var(--motion-ease); }
  .program-rest[aria-expanded="true"] svg { transform:rotate(-90deg); }
  .program-mixed { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-2); min-height:var(--button-height); margin-top:var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (prefers-reduced-motion: reduce) { .program-rest svg { transition:none; } }
</style>
