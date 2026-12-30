<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { connectGitHub } from "../../lib/connections/connect";
  import { addProjects, githubOwnerAndName, readRepositories, type GitHubRepository } from "../../lib/github/github";
  import { mutateJson } from "../../lib/mutate";
  import { settingsHref } from "../../lib/settings/address";
  import type { ProjectSummary } from "../../lib/types";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SegmentedControl from "../SegmentedControl.svelte";
  import RepositoryChoice from "./RepositoryChoice.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";

  /* Adds repositories to one project, or makes projects of them. */
  let { project }: { project?: ProjectSummary } = $props();
  const connections = createQuery(() => queries.connections());
  const accounts = $derived((connections.data?.accounts ?? []).filter(({ service, state }) => service === "github" && state === "active"));
  const accountIds = $derived(accounts.map(({ account_id }) => account_id).join());
  const names = $derived(accounts.flatMap(({ name }) => name ?? []).join(" and "));
  let sheet: SettingsSheet;
  let opening = 0;
  let isOpen = $state(false);
  let repositories = $state<GitHubRepository[] | null>(null);
  let chosen = $state<string[]>([]);
  let as = $state<string | null>("each");
  let name = $state("");
  let adding = $state(false);
  let error = $state<string | null>(null);

  const inThisProject = $derived(new Set(project?.repositories.map(({ repository_url }) => githubOwnerAndName(repository_url)?.toLowerCase())));
  function taken(repository: GitHubRepository): string | null {
    if (project) return inThisProject.has(repository.full_name.toLowerCase()) ? "in this project" : null;
    return repository.project_id === null ? null : "project already";
  }
  const picked = $derived((repositories ?? []).filter(item => chosen.includes(item.full_name) && taken(item) === null));
  const together = $derived(!project && as === "together");

  export function open(): void {
    chosen = []; as = "each"; name = "";
    isOpen = true;
    sheet.open();
  }
  // An account can connect while this sheet is open.
  $effect(() => { if (isOpen && accountIds) void read(); });
  async function read(): Promise<void> {
    const current = ++opening;
    repositories = null; error = null;
    try {
      const found = await readRepositories();
      if (opening === current) repositories = found;
    } catch (cause) {
      if (opening === current) error = errorMessage(cause);
    }
  }
  async function add(): Promise<void> {
    adding = true;
    error = null;
    try {
      if (project) {
        for (const { full_name, default_branch, account_id } of picked)
          await mutateJson(`/api/projects/${encodeURIComponent(project.id)}/repositories`, {
            method: "POST", body: { repository_url: `https://github.com/${full_name}.git`, default_branch, github_account_id: account_id }
          });
        await sheet.close();
      } else {
        const made = await addProjects(picked, together ? name.trim() : undefined);
        await sheet.close();
        // The person says there which repositories come only when needed.
        if (together) visit(settingsHref("projects", made[0].id));
      }
    } catch (cause) {
      error = errorMessage(cause);
    } finally {
      adding = false;
    }
  }
</script>

<SettingsSheet bind:this={sheet} title="Add repositories" onCancel={() => { if (!adding) void sheet.close(); }} onClosed={() => { opening += 1; isOpen = false; }}>
  {#if accountIds}
    <p>{names ? `Connected as ${names}. ` : ""}{project ? "New tasks get each one. You can change that after." : "Repositories that change together can be one project."}</p>
  {/if}
  {#if error ?? connections.error}<p role="alert">{error ?? errorMessage(connections.error)}</p>{/if}
  {#if connections.data && !accountIds}
    <p>GitHub is not connected.</p>
  {:else if repositories !== null}
    <RepositoryChoice {repositories} {taken} bind:chosen />
    {#if !project}
      <div class="as">
        <SegmentedControl name="repositories-as" label="Projects" bind:value={as} options={[{ value: "each", label: "A project for each" }, { value: "together", label: "One project together" }]} />
        {#if together}<input class="settings-input" bind:value={name} placeholder="Name of the project" aria-label="Name of the project" autocomplete="off" />{/if}
      </div>
    {/if}
  {:else if error === null && !connections.error}
    <p role="status">Loading your repositories…</p>
  {/if}
  <div class="settings-actions">
    <Button variant="ghost" disabled={adding} onclick={() => void sheet.close()}>Cancel</Button>
    {#if connections.data && !accountIds}
      <Button variant="primary" onclick={() => connectGitHub(connections.data!.accounts)}>Connect GitHub</Button>
    {:else if repositories === null && error !== null}
      <Button variant="primary" onclick={() => void read()}>Try again</Button>
    {:else}
      <Button variant="primary" disabled={adding || picked.length === 0 || (together && !name.trim())} onclick={() => void add()}>{adding ? "Adding…" : "Add"}</Button>
    {/if}
  </div>
</SettingsSheet>

<style>
  .as { display:grid; justify-items:start; gap:var(--space-3); }
</style>
