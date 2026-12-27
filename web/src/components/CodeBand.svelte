<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import type { CodePullRequest, TicketCodeRepository } from "../../../server/shared/ticketCode.ts";
  import { mutateJson } from "../lib/mutate";
  import { kept } from "../lib/keptPage.svelte";
  import { queries } from "../lib/queryCatalogue";
  import { errorMessage } from "../lib/ui";
  import Button from "./Button.svelte";
  import PageCardRow from "./pageKit/PageCardRow.svelte";

  let { ticketId, ticketReadAt }: { ticketId: string; ticketReadAt: number } = $props();
  const open = kept("code:open", false);
  const code = createQuery(() => queries.ticketCode(ticketId));
  // The Ticket is read again when it changes, and its code is part of it. The page hands the time over:
  // a second reader of the same query here makes Svelte 5.56.4 lose an update, and the page stops drawing.
  let seen: { id: string; at: number } | null = null;
  $effect(() => {
    const now = { id: ticketId, at: ticketReadAt };
    if (seen?.id === now.id && seen.at !== now.at) untrack(() => void code.refetch());
    seen = now;
  });

  const repositories = $derived(code.data?.repositories ?? []);
  const addable = $derived(code.data?.addable ?? []);
  const count = (state: CodePullRequest["state"][]) =>
    repositories.flatMap(({ pull_requests }) => pull_requests).filter(item => state.includes(item.state)).length;
  const meta = $derived.by(() => {
    const [open, merged] = [count(["open", "draft"]), count(["merged"])];
    return open || merged ? `${open || merged} ${open ? "open" : "merged"} pull ${(open || merged) === 1 ? "request" : "requests"}` : undefined;
  });

  function note({ state, unpushed_files }: TicketCodeRepository): string {
    if (state === "getting") return "Getting the code…";
    if (state === "waiting") return "Comes when the work starts again";
    return unpushed_files ? `${unpushed_files} ${unpushed_files === 1 ? "file" : "files"} not pushed` : "";
  }
  function stateText({ state, base_branch }: CodePullRequest): string {
    if (state === "merged") return `Merged into ${base_branch}`;
    return state === "closed" ? "Closed" : `${state === "draft" ? "Draft" : "Open"}, into ${base_branch}`;
  }

  let failed = $state<{ name: string; text: string } | null>(null);
  let adding = $state<string | null>(null);
  async function add(name: string): Promise<void> {
    adding = name;
    failed = null;
    try {
      await mutateJson(`/api/tickets/${encodeURIComponent(ticketId)}/repositories`, { method: "POST", body: { name } });
      await code.refetch();
    } catch (error) {
      failed = { name, text: errorMessage(error) };
    } finally {
      adding = null;
    }
  }
</script>

{#if repositories.length || addable.length}
  <PageCardRow icon="code" name="Code" bind:open={open.value} {meta} data-code-band>
    <div class="code">
      {#each repositories as repository (repository.folder ?? `/${repository.name}`)}
        {@const text = note(repository)}
        <div class="repository" data-code-repository={repository.name}>
          <span class="name">{repository.name}{#if text}<small>{text}</small>{/if}</span>
          {#if repository.pull_requests.length}
            <div class="pulls">
              {#each repository.pull_requests as pull (pull.url)}
                <a href={pull.url} target="_blank" rel="noreferrer" title={pull.title}>
                  <span class="name">Pull request {pull.number}<small>{stateText(pull)}</small></span>
                  <small class="size">+{pull.additions} −{pull.deletions}</small>
                </a>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
      {#each addable as { name, failure } (name)}
        {@const text = failed?.name === name ? failed.text : failure}
        <div class="repository out" data-code-addable={name}>
          <span class="name">{name}<small class:failed={text !== null} role={text === null ? undefined : "alert"}>{text ?? "Not in this task"}</small></span>
          <Button variant="ghost" disabled={adding !== null} onclick={() => void add(name)}>{adding === name ? "Adding…" : text === null ? "Add" : "Try again"}</Button>
        </div>
      {/each}
    </div>
  </PageCardRow>
{/if}

<style>
  .code { padding:0 var(--list-pad) 0 var(--list-inset); font:var(--list-row); color:var(--cv-t2); }
  .repository { display:flex; align-items:center; gap:var(--cv-s4); min-height:56px; padding-block:var(--cv-s2); }
  .name { flex:1; min-width:0; display:grid; gap:2px; overflow-wrap:anywhere; }
  small { font:var(--list-meta); color:var(--cv-system-ink); }
  .failed { color:var(--accent-error); }
  .pulls { display:grid; gap:var(--cv-s2); }
  a { display:flex; align-items:center; gap:var(--cv-s4); color:inherit; text-decoration:none; }
  a .name { width:180px; flex:none; }
  a:hover .name { text-decoration:underline; text-decoration-color:var(--cv-system-ink); text-underline-offset:3px; }
  a small { text-decoration:none; }
  .size { min-width:80px; text-align:right; white-space:nowrap; }
  .out { color:var(--cv-t3); }
  .out :global(.button) { margin-right:calc(-1 * var(--button-pad-x)); }
  @media (max-width: 720px) {
    .repository:has(.pulls) { flex-direction:column; align-items:stretch; gap:var(--cv-s2); }
    a .name { width:auto; flex:1; }
  }
</style>
