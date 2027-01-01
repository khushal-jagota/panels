<script lang="ts">
  import type { Snippet } from "svelte";
  import type { SkeletonShape, SkeletonLayout } from "../lib/skeleton/contracts";
  import ErrorLine from "./ErrorLine.svelte";
  import { errorCode } from "../lib/ui";
  import { connectionNow, isRepeatedRead } from "../lib/repeatedReads";
  import SkeletonRegion from "./SkeletonRegion.svelte";

  let { error, loading = false, hasData = false, loadingText, shape, layout = "flow", children }: {
    error?: unknown;
    loading?: boolean;
    hasData?: boolean;
    loadingText: string;
    shape: SkeletonShape;
    layout?: SkeletonLayout;
    children?: Snippet;
  } = $props();
  const code = $derived(errorCode(error));
  const repeats = $derived(isRepeatedRead(error, $connectionNow));
  // The connection is back, and the read runs again.
  const readsAgain = $derived(repeats && $connectionNow.connected);
  const shownError = $derived(!error || readsAgain ? null : code !== "network" && code !== "timeout" && !repeats ? error
    : hasData ? null : { code, message: "Can't load this until Regular Staff is back." });
</script>

<SkeletonRegion {shape} {layout} {loadingText} loading={!hasData && (readsAgain || (!error && loading))}>
  {#if shownError}<ErrorLine error={shownError} />{/if}
  {#if hasData || !error}{@render children?.()}{/if}
</SkeletonRegion>
