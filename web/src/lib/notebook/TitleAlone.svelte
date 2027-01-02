<script lang="ts">
  /* Stands in for the page and the list, which the next pull requests bring. It shows only the name. */
  import { createQuery } from "../createQuery";
  import { read_address, type ThingViewProps } from "../things";
  import { describeInNotebook } from "./queries";

  let { id, kind }: Pick<ThingViewProps, "id"> & { kind?: string } = $props();
  const described = createQuery(() => describeInNotebook({ kind: kind ?? read_address(location.hash)?.kind ?? "page", id }));
</script>

<h1>{described.data && described.data.is !== "gone" ? described.data.name : ""}</h1>

<style>
  h1 { width:min(var(--page-measure), calc(100% - 2 * var(--space-5))); margin:var(--space-5) auto 0; color:var(--tone-strong); font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); line-height:32px; }
</style>
