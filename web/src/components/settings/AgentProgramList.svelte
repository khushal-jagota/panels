<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import type { AgentAccessResponse } from "../../../../server/agent_access/contracts";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import { copyToClipboard } from "../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { afterTheChange, missingSandboxText, withMode, type AgentProgramSettings } from "../../lib/settings/agentPrograms";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* The modes of each agent program, with the names of the program. */
  const access = createQuery(() => queries.agentAccess());
  const dangerousMode = createQuery(() => queries.dangerousMode());
  const drivers = createQuery(() => queries.drivers());
  const client = useQueryClient();

  let chosen = $state<Record<string, string>>({});
  let said = $state<Record<string, string | null>>({});
  let failed = $state<Record<string, string>>({});
  let attempts = 0;
  const latest: Record<string, number> = {};
  const showsRest = kept("programs-not-installed", false);
  let copied = $state<string | null>(null);

  const programs = $derived((access.data?.programs ?? []).map(program => withMode(program, chosen[program.program])));
  const installed = $derived(programs.filter(program => program.installed));
  const rest = $derived(programs.filter(program => !program.installed));
  const icons = $derived(new Map(drivers.data?.drivers.map(driver => [driver.driver_kind, driver.icon])));

  async function choose(program: string, mode: string): Promise<void> {
    const attempt = ++attempts;
    // Only the latest press of a program may move its row.
    const isLatest = () => latest[program] === attempt;
    latest[program] = attempt;
    chosen[program] = mode;
    delete failed[program];
    said = {};
    try {
      const saved = await mutateJson<AgentAccessResponse>("/api/agent-access", { method: "PUT", body: { programs: { [program]: mode } } });
      const settled = isLatest();
      await client.cancelQueries({ queryKey: queries.agentAccess().queryKey });
      client.setQueryData(queries.agentAccess().queryKey, held => held && { ...held, body: saved });
      const now = saved.programs.find(one => one.program === program);
      if (settled && now) { said[program] = afterTheChange(now, saved.waits_for_next_message?.[program]); delete chosen[program]; }
    } catch (error) {
      if (isLatest()) { delete chosen[program]; failed[program] = saveFailureText(error, "Could not save. Regular Staff did not change this program."); }
    }
  }
  async function copy(command: string): Promise<void> {
    if (!(await copyToClipboard(command))) return;
    copied = command;
    setTimeout(() => { if (copied === command) copied = null; }, COPIED_MARK_MS);
  }
</script>

{#snippet row(program: AgentProgramSettings)}
  {@const icon = icons.get(program.program)}
  {@const mode = program.modes.find(mode => mode.id === program.mode)}
  {@const missing = mode?.needs_sandbox ? program.missing_sandbox : []}
  {@const note = said[program.program]}
  {#snippet lead()}{#if icon}<img class="program-mark" src={icon.url} alt="" data-mono-mark={icon.monochrome || undefined} />{/if}{/snippet}
  {#snippet description()}
    {program.detail ?? ""}
    {#each missing as sandbox (sandbox.computer)}
      <span class="program-note program-sandbox"><span>{missingSandboxText(program.label, sandbox)}</span>
        {#if sandbox.install_command}<Button variant="ghost" onclick={() => void copy(sandbox.install_command!)}>{copied === sandbox.install_command ? "Copied" : "Copy install command"}</Button>{/if}
      </span>
    {/each}
    <span class="program-note" role="status">{note ?? ""}</span>
  {/snippet}
  {#snippet control()}
    <span class="program-mode"><ChoiceMenu wide label={program.label} placeholder="Another mode" value={program.mode ?? ""}
      options={program.modes.map(({ id, label, detail }) => ({ value: id, label, note: detail }))} onchange={mode => void choose(program.program, mode)} /></span>
  {/snippet}
  <SettingsRow label={program.label} {lead} stack={program.modes.length > 0} rowId={`agents:program:${program.program}`} error={failed[program.program] ?? null}
    {description} value={program.modes.length ? undefined : { quiet: "No modes" }} control={program.modes.length ? control : undefined} />
{/snippet}

<SettingsRead title="Agent programs" first={false} error={access.error} hasData={access.data !== undefined} onRetry={() => access.refetch()}
  loadingText="Loading agent programs…" failure="Could not read the agent programs." rows={3} switches>
  <SettingsSection title="Agent programs" note={dangerousMode.data?.enabled ? "Dangerous mode is on. Regular Staff says yes to each question of these programs. Their modes do not change." : "Each program has its own modes. A mode that asks stops mistakes. It is not a wall."}>
    {#each installed as program (program.program)}{@render row(program)}{/each}
    {#if rest.length}
      <button type="button" class="program-rest" aria-expanded={showsRest.value} data-settings-row="agents:programs-not-installed" onclick={() => (showsRest.value = !showsRest.value)}>
        <span>Not installed</span><span class="program-count">{rest.length} {rest.length === 1 ? "program" : "programs"}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5.5 6.5 6.5L9 18.5" /></svg>
      </button>
      {#if showsRest.value}{#each rest as program (program.program)}{@render row(program)}{/each}{/if}
    {/if}
  </SettingsSection>
</SettingsRead>

<style>
  .program-mark { width:18px; height:18px; object-fit:contain; }
  .program-mode { flex:1 0 176px; min-width:0; }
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
  @media (prefers-reduced-motion: reduce) { .program-rest svg { transition:none; } }
</style>
