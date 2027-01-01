<script lang="ts">
  import type { FileSet } from "../../../../server/starting_files/contracts";
  import { CHIEF_LABEL } from "../../../../server/shared/identity";
  import { createQuery } from "../../lib/createQuery";
  import AgentProgramList from "./AgentProgramList.svelte";
  import ConnectionDangerousMode from "../connections/ConnectionDangerousMode.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import SettingsModelRow from "./SettingsModelRow.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSectionIcon from "./SettingsSectionIcon.svelte";
  import SettingsSkillSections from "./SettingsSkillSections.svelte";
  import SettingsStartingFiles from "./SettingsStartingFiles.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";
  import { fetchJson } from "../../lib/api";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { resourceStateForQueries } from "../../lib/resourceStateForQueries";
  import { settingsHref, type SettingsAgentId } from "../../lib/settings/address";
  import { launchModelParts } from "../../lib/settings/launchModel";
  import type { ModelDoor } from "../../lib/settings/modelSetting.svelte";
  import { saveValue } from "../../lib/settings/saveEdit";
  import { saveSkillField } from "../../lib/skills";
  import type { ChiefManagementSettings, EmployeeConfigurationSnapshot } from "../../lib/types";

  /* Staff: The Boss, the Manager role and what every Worker shares. The list shows each
     one's model. A detail page holds the model picker, the starting files, then the skill of
     the agents that have no starting files. */
  let { detail }: { detail: string | null } = $props();
  let id = $derived(detail as SettingsAgentId | null);

  const boss = createQuery(() => ({ ...queries.chiefSettings(), enabled: id === null || id === "chief-of-staff" }));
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
      name: "All staff", skill: "panels-worker",
      descriptionAriaLabel: "Staff skill description",
      bodyAriaLabel: "Staff skill Markdown body",
      bodyPlaceholder: "Write the complete shared Staff skill body..."
    }
  } as const;

  let skills = $derived(new Map((skillsHome.data?.skills ?? []).map((skill) => [skill.name, skill])));
  let chief = $derived(boss.data);
  const startingFiles = createQuery(() => ({ ...queries.startingFiles(), enabled: id !== null }));
  function skillNote(fileSet: FileSet): string | undefined {
    return startingFiles.data?.starting_files.some((file) => file.file_set === fileSet) ? "Only for agents that began without starting files." : undefined;
  }
  let title = $derived(id === null ? "Managers and staff" : id === "chief-of-staff" ? (chief?.label ?? CHIEF_LABEL) : profiles[id].name);

  function model(value: EmployeeConfigurationSnapshot | undefined): { text: string; quiet?: string } {
    if (!value) return { text: "" };
    const { model, effort } = launchModelParts(value, backends.data ?? [], drivers.data?.drivers);
    return { text: model, quiet: effort };
  }

  const bossModel: ModelDoor = {
    save: async (next, from) =>
      (await saveValue<ChiefManagementSettings>("/api/managers/chief/launch-defaults", next, from, queries.chiefSettings().queryKey)).launch_defaults,
    read: async () => (await fetchJson<ChiefManagementSettings>("/api/managers/chief/settings")).launch_defaults
  };
  const managerModel: ModelDoor = {
    save: (next, from) => saveValue("/api/managers/launch-defaults", next, from, queries.managerLaunchDefaults().queryKey),
    read: () => fetchJson("/api/managers/launch-defaults")
  };

  function saveDangerousMode(enabled: boolean): Promise<unknown> {
    return mutateJson("/api/dangerous-mode", { method: "PUT", body: { enabled } });
  }
</script>

<SettingsPage {title} parent={id === null ? undefined : { label: "Managers and staff", href: settingsHref("agents") }}>
  {#if id === null}
    {@const staff = resourceStateForQueries(boss, skillsHome)}
    <SettingsRead error={staff.error} hasData={staff.hasData} onRetry={() => Promise.all([boss.refetch(), skillsHome.refetch()])} loadingText="Loading Managers and staff…">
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
            <SettingsRow label="All staff" href={settingsHref("agents", "worker-skill")} rowId="agents:worker-skill">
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
          description="The Boss, all Managers and all staff get full access on every machine. Regular Staff grants every permission without asking you. Connected services have their own switch. Nothing stops a harmful command. If a backend sets access at startup, the change takes effect at the next message."
          checked={dangerousMode.data?.enabled ?? false} save={saveDangerousMode}
          failureText="Could not save. Regular Staff did not change Dangerous mode." />
        <ConnectionDangerousMode bare rowId="agents:connection-dangerous-mode" />
      </SettingsSection>
    </SettingsRead>
    <AgentProgramList />
  {:else if id === "chief-of-staff"}
    <SettingsRead error={boss.error} hasData={boss.data !== undefined} onRetry={() => boss.refetch()} loadingText="Loading Managers and staff…">
      {#if chief}
        <SettingsSection first>
          <SettingsModelRow rowId="agents:chief-of-staff:model" value={chief.launch_defaults} door={bossModel} />
        </SettingsSection>
        <SettingsStartingFiles fileSet="chief" empty="No files yet. The Boss uses the skill." />
        <SettingsSkillSections skill={chief.skill} note={skillNote("chief")} rowIdPrefix="agents:chief-of-staff"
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
                value={managerDefaults.data} door={managerModel} />
            {/if}
          </SettingsSection>
        </SettingsRead>
      {/if}
      {@const fileSet = id === "manager" ? "manager" : "worker"}
      <SettingsStartingFiles {fileSet} first={id !== "manager"} empty={id === "manager" ? "No files yet. New Managers use the skill." : "No files yet. New staff use the skill."} />
      <SettingsRead first={false} error={skillsHome.error} hasData={skillsHome.data !== undefined} onRetry={() => skillsHome.refetch()}
        loadingText="Loading skill…" failure="Could not read the skill.">
        {#if skill}
          <SettingsSkillSections {skill} note={skillNote(fileSet)} rowIdPrefix={`agents:${id}`}
            descriptionAriaLabel={profile.descriptionAriaLabel} bodyAriaLabel={profile.bodyAriaLabel}
            bodyPlaceholder={profile.bodyPlaceholder}
            onSave={(field, raw, original) => saveSkillField(skill.name, field, raw, original)} />
        {/if}
      </SettingsRead>
    {/key}
  {/if}
</SettingsPage>
