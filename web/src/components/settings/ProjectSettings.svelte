<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { githubOwnerAndName } from "../../lib/github/github";
  import { mutateJson } from "../../lib/mutate";
  import { settingsHref } from "../../lib/settings/address";
  import { errorMessage } from "../../lib/ui";
  import { address_holds_a_login } from "../../../../server/shared/repositoryAddress";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import type { ProjectRepository } from "../../../../server/projects/contracts.ts";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import PageActionsMenu from "../pageHeader/PageActionsMenu.svelte";
  import AddRepositoriesSheet from "./AddRepositoriesSheet.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* The projects, or the repositories of the one that `detail` names. */
  let { detail = null }: { detail?: string | null } = $props();
  const projects = createQuery(() => queries.projects());
  const project = $derived(projects.data?.projects.find(({ id }) => id === detail));
  let sheet: AddRepositoriesSheet;
  let failed = $state<{ id: string; text: string } | null>(null);

  const USES = [{ value: "every_ticket", label: "In every task" }, { value: "when_needed", label: "When needed" }] as const;
  /** An address from before the check can hold a password. The page never shows it. */
  const place = ({ repository_url: saved, default_branch }: ProjectRepository) => {
    const unsafe = address_holds_a_login(saved);
    const address = unsafe ? saved.replace(/\/\/[^/]*@/, "//") : saved;
    return `${githubOwnerAndName(address) ?? address}${default_branch ? `, branch ${default_branch}` : ""}${unsafe ? ". Its address holds a password or a token. Ask The Boss to change it." : ""}`;
  };

  async function change({ id }: ProjectRepository, request: { method: "PATCH"; body: object } | { method: "DELETE" }): Promise<void> {
    failed = null;
    try {
      await mutateJson(`/api/projects/${encodeURIComponent(detail!)}/repositories/${encodeURIComponent(id)}`, request);
    } catch (error) {
      failed = { id, text: errorMessage(error) };
    }
  }
  function menu(repository: ProjectRepository): PageMenuEntry[][] {
    const branch: PageMenuEntry = { id: "branch", label: "Branch", value: repository.default_branch ?? undefined,
      field: { value: repository.default_branch ?? "", placeholder: "main", save: value => void change(repository, { method: "PATCH", body: { default_branch: value || null } }) } };
    // The other repositories need a main one.
    if (repository.ticket_use === "main" && project!.repositories.length > 1) return [[branch]];
    return [[branch], [{ id: "remove", label: "Remove from project", destructive: true, run: () => void change(repository, { method: "DELETE" }) }]];
  }
</script>

{#if detail === null}
  <SettingsPage title="Projects">
    {#snippet meta()}The code that staff work on.{/snippet}
    {#snippet actions()}<Button onclick={() => sheet.open()}>Add repositories</Button>{/snippet}
    <SettingsRead error={projects.error} hasData={projects.data !== undefined} onRetry={() => projects.refetch()} loadingText="Loading projects…">
      <SettingsSection first>
        {#each projects.data?.projects ?? [] as item (item.id)}
          <SettingsRow label={item.name} description={item.repositories.map(({ name }) => name).join(", ") || "No repository"}
            href={settingsHref("projects", item.id)} rowId={`project:${item.id}`} />
        {:else}
          <p class="settings-none">There are no projects yet.</p>
        {/each}
      </SettingsSection>
    </SettingsRead>
  </SettingsPage>
{:else}
  <SettingsPage title={project?.name ?? "Project"} parent={{ label: "Projects", href: settingsHref("projects") }}>
    <SettingsRead error={projects.error} hasData={projects.data !== undefined} onRetry={() => projects.refetch()} loadingText="Loading project…">
      {#if project}
        <SettingsSection title="Repositories" first>
          {#snippet action()}<Button variant="ghost" onclick={() => sheet.open()}>Add repositories</Button>{/snippet}
          {#each project.repositories as repository (repository.id)}
            <SettingsRow label={repository.name} tag={repository.ticket_use === "main" && project.repositories.length > 1 ? "Main" : undefined}
              description={place(repository)} rowId={`repository:${repository.name}`} error={failed?.id === repository.id ? failed.text : null}>
              {#snippet control()}
                {#if repository.ticket_use === "main"}<span class="always">In every task</span>
                {:else}<ChoiceMenu label={`When staff get ${repository.name}`} options={USES} value={repository.ticket_use} variant="ghost"
                  onchange={ticket_use => void change(repository, { method: "PATCH", body: { ticket_use } })} />{/if}
                <PageActionsMenu label={`${repository.name} actions`} groups={menu(repository)} />
              {/snippet}
            </SettingsRow>
          {:else}
            <p class="settings-none">This project has no repository yet.</p>
          {/each}
        </SettingsSection>
      {:else}
        <SettingsSection first><p class="settings-none">This project is not on the Projects list. It may have been removed.</p></SettingsSection>
      {/if}
    </SettingsRead>
  </SettingsPage>
{/if}
<AddRepositoriesSheet bind:this={sheet} {project} />

<style>
  .always { padding-right:var(--button-pad-x); color:var(--tone-tertiary); font-size:var(--type-row); }
</style>
