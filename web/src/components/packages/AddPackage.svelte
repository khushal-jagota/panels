<script lang="ts">
  import type { PackageHere } from "../../../../server/packages/contracts";
  import { addPackage, adding } from "../../lib/packages/adding.svelte";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import Button from "../Button.svelte";
  import PackageState from "./PackageState.svelte";
  import WaitingButton from "./WaitingButton.svelte";

  /* What a person can do with a package of another person: Hire it, then open your Manager. */
  let { entry, onPage = false, accounts }: { accounts?:Record<string,string>; entry: PackageHere & { id: string; title: string; content_hash?: string }; onPage?: boolean } = $props();

  function add(event: MouseEvent): void {
    const picture = (event.currentTarget as HTMLElement).closest("[data-package]")?.querySelector<HTMLElement>("[data-package-picture]") ?? null;
    void addPackage(entry.id, picture, entry.content_hash, accounts);
  }
</script>

{#if entry.author_manager_id}<PackageState word="Published" />
{:else if entry.added_manager_id && onPage}<Button href={workspaceAddress({ kind: "manager", id: entry.added_manager_id, page: "conversation" })}>Open</Button>
{:else if entry.added_manager_id}<PackageState word="Hired" />
{:else}<WaitingButton word="Hire" label={`Hire ${entry.title}`} variant={onPage ? "primary" : "secondary"} waiting={adding.get(entry.id)?.error === null} onclick={add} />{/if}
