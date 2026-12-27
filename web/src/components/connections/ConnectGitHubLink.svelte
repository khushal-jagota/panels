<script lang="ts">
  /* "Connect GitHub" inside a sentence. It opens the one connect sheet in place. */
  import { createQuery } from "@tanstack/svelte-query";
  import { connectGitHub } from "../../lib/connections/connect";
  import { queries } from "../../lib/queryCatalogue";

  const connections = createQuery(() => queries.connections());
</script>

<button type="button" disabled={!connections.data} onclick={() => connectGitHub(connections.data!.accounts)}>Connect GitHub</button>

<style>
  button { padding:0; border:0; background:none; color:var(--tone-strong); font:inherit; text-decoration:underline; text-underline-offset:3px; cursor:pointer; }
</style>
