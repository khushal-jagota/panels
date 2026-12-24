<script lang="ts">
  import type { PartKind } from "../../../../lib/settings/proposalShapes";

  /* Each kind of part as a small drawing of itself. */
  let { kind }: { kind: PartKind } = $props();
</script>

<svg viewBox="0 0 72 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {#if kind === "text"}<path d="M10 11h52M10 20h46M10 29h30" />
  {:else if kind === "number"}<text x="36" y="31" text-anchor="middle" font-size="28" font-weight="600" letter-spacing="-1" fill="currentColor" stroke="none">42</text>
  {:else if kind === "choice"}<rect x="8" y="12" width="26" height="16" rx="8" fill="currentColor" stroke="none" /><rect x="39" y="13" width="25" height="14" rx="7" opacity=".6" />
  {:else if kind === "table"}<path d="M10 9h14M31 9h12M50 9h12" opacity=".6" /><path d="M10 16h52" stroke-width="1.5" /><path d="M10 23h16M31 23h10M50 23h8M10 32h12M31 32h12M50 32h10" />
  {:else if kind === "images"}<rect x="8" y="7" width="38" height="26" rx="4" fill="currentColor" stroke="none" opacity=".35" /><path d="m12 29 10-10 7 7 5-5 8 8" /><rect x="51" y="7" width="13" height="26" rx="4" fill="currentColor" stroke="none" opacity=".2" />
  {:else if kind === "file"}<path d="M12 9h9l6 6v16H12zM21 9v6h6" /><path d="M35 17h26M35 25h16" opacity=".6" />
  {:else if kind === "html"}<path d="M10 14h52" opacity=".45" /><path d="M10 14h28" /><circle cx="38" cy="14" r="5" fill="currentColor" stroke="none" /><path d="M12 32v-6M22 32v-9M32 32v-4M42 32v-8M52 32v-5" opacity=".6" />
  {:else if kind === "anything"}<path d="M10 10h52M10 18h30" /><rect x="8" y="24" width="22" height="11" rx="3" fill="currentColor" stroke="none" opacity=".35" /><path d="M38 30h24" opacity=".45" /><circle cx="48" cy="30" r="4" fill="currentColor" stroke="none" />
  {:else}<g fill="currentColor" stroke="none" opacity=".35"><rect x="8" y="7" width="16" height="13" rx="3" /><rect x="28" y="7" width="16" height="13" rx="3" /><rect x="48" y="7" width="16" height="13" rx="3" /></g><path d="M9 27h13M29 27h13M49 27h13M9 33h8M29 33h8M49 33h8" />{/if}
</svg>
