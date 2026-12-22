<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import SettingsModelRow from "./SettingsModelRow.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSectionIcon from "./SettingsSectionIcon.svelte";
  import SettingsSkillSections from "./SettingsSkillSections.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { queryClient } from "../../lib/queryClient";
  import { resourceStateForQueries } from "../../lib/resourceStateForQueries";
  import { settingsHref, type SettingsAgentId } from "../../lib/settings/address";
  import { launchModelParts } from "../../lib/settings/launchModel";
  import { saveSkillField } from "../../lib/skills";
  import type { ChiefManagementSettings, EmployeeConfigurationSnapshot } from "../../lib/types";

  /* Staff: The Boss, the Manager role and the skill every Worker shares. The list shows each
     one's model; a detail page holds the model picker, then the skill. The
     Manager and Worker skill rows appear only while their skill rows exist. */
  let { detail }: { detail: string | null } = $props();
  let id = $derived(detail as SettingsAgentId | null);

  const workers = createQuery(() => ({ ...queries.workers(), enabled: id === null || id === "chief-of-staff" }));
  const skillsHome = createQuery(() => ({ ...queries.skillsHome(), enabled: id !== "chief-of-staff" }));
  const managerDefaults = createQuery(() => ({ ...queries.managerLaunchDefaults(), enabled: id === null || id === "manager" }));
  const backends = createQuery(() => ({ ...queries.backends(), enabled: id === null }));
  const drivers = createQuery(() => ({ ...queries.drivers(), enabled: id === null }));
  const dangerousMode = createQuery(() => ({ ...queries.dangerousMode(), enabled: id === null }));

  const profiles = {
    manager: {
      name: "Manager", skill: "panels-manager",
      descriptionAriaLabel: "Manager skill description",
      bodyAriaLabel: "Manager skill Markdown body",
      bodyPlaceholder: "Write the complete Manager skill body..."
    },
    "worker-skill": {
      name: "Worker skill", skill: "panels-worker",
      descriptionAriaLabel: "Worker skill description",
      bodyAriaLabel: "Worker skill Markdown body",
      bodyPlaceholder: "Write the complete shared Worker skill body..."
    }
  } as const;

  let skills = $derived(new Map((skillsHome.data?.skills ?? []).map((skill) => [skill.name, skill])));
  let chief = $derived(workers.data?.chief_of_staff);
  let title = $derived(id === null ? "Managers and Workers" : id === "chief-of-staff" ? (chief?.label ?? "The Boss") : profiles[id].name);

  function model(value: EmployeeConfigurationSnapshot | undefined): { text: string; quiet?: string } {
    if (!value) return { text: "" };
    const { model, effort } = launchModelParts(value, backends.data ?? [], drivers.data?.drivers);
    return { text: model, quiet: effort };
  }

  // An earlier refresh can still carry the previous model after a save, so each save cancels it.
  async function saveChiefLaunchDefaults(next: EmployeeConfigurationSnapshot, original: EmployeeConfigurationSnapshot): Promise<EmployeeConfigurationSnapshot> {
    const saved = await mutateJson<ChiefManagementSettings>("/api/workers/chief-of-staff/launch-defaults", { method: "PUT", body: { ...next, edited_from: original } });
    await queryClient.cancelQueries({ queryKey: queries.workers().queryKey, exact: true });
    return saved.launch_defaults;
  }

  function saveDangerousMode(enabled: boolean): Promise<unknown> {
    return mutateJson("/api/dangerous-mode", { method: "PUT", body: { enabled } });
  }

  async function saveManagerLaunchDefaults(next: EmployeeConfigurationSnapshot, original: EmployeeConfigurationSnapshot): Promise<EmployeeConfigurationSnapshot> {
    const saved = await mutateJson<EmployeeConfigurationSnapshot>("/api/managers/launch-defaults", { method: "PUT", body: { ...next, edited_from: original } });
    await queryClient.cancelQueries({ queryKey: queries.managerLaunchDefaults().queryKey, exact: true });
    return saved;
  }
</script>

<SettingsPage {title} parent={id === null ? undefined : { label: "Managers and Workers", href: settingsHref("agents") }}>
  {#if id === null}
    {@const staff = resourceStateForQueries(workers, skillsHome)}
    <SettingsRead error={staff.error} hasData={staff.hasData} onRetry={() => Promise.all([workers.refetch(), skillsHome.refetch()])} loadingText="Loading Managers and Workers…">
      {#if chief}
        <SettingsSection first>
          <SettingsRow label={chief.label} href={settingsHref("agents", "chief-of-staff")} value={model(chief.launch_defaults)} rowId="agents:chief-of-staff">
            {#snippet lead()}<FeltAvatar owner={{ kind: "chief" }} size={24} role="still" />{/snippet}
          </SettingsRow>
          {#if skills.has("panels-manager")}
            <SettingsRow label="Manager" href={settingsHref("agents", "manager")} value={model(managerDefaults.data)} rowId="agents:manager">
              {#snippet lead()}<SettingsSectionIcon section="agents" />{/snippet}
            </SettingsRow>
          {/if}
          {#if skills.has("panels-worker")}
            <SettingsRow label="Worker skill" href={settingsHref("agents", "worker-skill")} value={{ quiet: "Shared by every Worker" }} rowId="agents:worker-skill">
              {#snippet lead()}<SettingsSectionIcon section="workers" />{/snippet}
            </SettingsRow>
          {/if}
        </SettingsSection>
      {/if}
    </SettingsRead>
    <SettingsRead title="Permissions" first={false} error={dangerousMode.error} hasData={dangerousMode.data !== undefined} onRetry={() => dangerousMode.refetch()}
      loadingText="Loading Dangerous mode…" failure="Could not read Dangerous mode." rows={1} switches>
      <SettingsSection title="Permissions">
        <SettingsSwitchRow label="Dangerous mode" danger rowId="agents:dangerous-mode"
          description="The Boss, all Managers and all Workers get full access on every machine. Regular Staff grants every permission without User input. Nothing stops a harmful command. If a backend sets access at startup, the change takes effect at the next message."
          checked={dangerousMode.data?.enabled ?? false} save={saveDangerousMode}
          failureText="Could not save. Regular Staff did not change Dangerous mode." />
      </SettingsSection>
    </SettingsRead>
  {:else if id === "chief-of-staff"}
    <SettingsRead error={workers.error} hasData={workers.data !== undefined} onRetry={() => workers.refetch()} loadingText="Loading Managers and Workers…">
      {#if chief}
        <SettingsSection first>
          <SettingsModelRow rowId="agents:chief-of-staff:model" value={chief.launch_defaults} onSave={saveChiefLaunchDefaults} />
        </SettingsSection>
        <SettingsSkillSections skill={chief.skill} rowIdPrefix="agents:chief-of-staff"
          descriptionAriaLabel="The Boss’s skill description" bodyAriaLabel="The Boss’s skill Markdown body"
          bodyPlaceholder="Write the complete skill body for the Boss..."
          onSave={(field, raw, original) => saveSkillField(chief.skill.name, field, raw, original)} />
      {/if}
    </SettingsRead>
  {:else}
    {@const profile = profiles[id]}
    {@const skill = skills.get(profile.skill)}
    {#key id}
      {#if id === "manager"}
        <SettingsRead error={managerDefaults.error} hasData={managerDefaults.data !== undefined} onRetry={() => managerDefaults.refetch()}
          loadingText="Loading Manager model…" failure="Could not read the model." rows={1}>
          <SettingsSection first>
            {#if managerDefaults.data}
              <SettingsModelRow description="Applies to new Managers." rowId="agents:manager:model"
                value={managerDefaults.data} onSave={saveManagerLaunchDefaults} />
            {/if}
          </SettingsSection>
        </SettingsRead>
      {/if}
      <SettingsRead first={id !== "manager"} error={skillsHome.error} hasData={skillsHome.data !== undefined} onRetry={() => skillsHome.refetch()}
        loadingText="Loading skill…" failure="Could not read the skill.">
        {#if skill}
          <SettingsSkillSections {skill} first={id !== "manager"} rowIdPrefix={`agents:${id}`}
            descriptionAriaLabel={profile.descriptionAriaLabel} bodyAriaLabel={profile.bodyAriaLabel}
            bodyPlaceholder={profile.bodyPlaceholder}
            onSave={(field, raw, original) => saveSkillField(skill.name, field, raw, original)} />
        {/if}
      </SettingsRead>
    {/key}
  {/if}
</SettingsPage>
