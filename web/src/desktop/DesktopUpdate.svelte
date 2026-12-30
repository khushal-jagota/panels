<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { DesktopUpdateView } from "../../../desktop/src/updates/contracts";
  import UpdateConfirm from "../components/UpdateConfirm.svelte";
  import UpdateCover from "../components/UpdateCover.svelte";
  import { desktopUpdateCover } from "./updateCover";
  import { desktopBridge } from "./bridge";

  const bridge = desktopBridge();
  let confirmation: UpdateConfirm;
  let native = $state.raw<DesktopUpdateView>();
  let restored = $state(false);
  let error = $state<string | null>(null);
  let backdrop = $state<string | null>(null);
  let picture = $state<HTMLImageElement>();
  let version = $state<string | null>(null);
  let cover = $derived(desktopUpdateCover(native, error, version));

  async function action(name: Parameters<typeof bridge.desktopUpdate>[0]): Promise<void> {
    try {
      const [next] = await Promise.all([
        bridge.desktopUpdate(name),
        name === "open" && backdrop ? picture!.decode() : undefined,
      ]);
      if (name === "dismiss") return;
      // A local failure leaves the old offer in the controller until Continue.
      if (name === "status" && native?.phase === "failed" && next.phase === "offer") return;
      if (name === "open") restored = next.phase === "running" || next.phase === "late" || next.phase === "failed";
      native = next;
      error = null;
      if (native.phase === "offer") {
        await tick();
        await confirmation.open(native.withServer ? native.status ?? undefined : undefined);
      }
    } catch (cause) {
      if (name === "open" && backdrop) throw cause;
      error = cause instanceof Error ? cause.message : "Regular Staff could not open the update.";
      if (!native) native = { phase: "unavailable", status: null };
    }
  }

  async function painted() {
    await tick();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }

  async function open() {
    try {
      const page = await bridge.desktopUpdatePage();
      version = page.version;
      backdrop = page.backdrop;
      if (backdrop) await tick();
      await action("open");
    } catch {
      await bridge.desktopUpdate("openFailed");
      if (backdrop) return;
      error = "Regular Staff could not open the update. Try again.";
      native = { phase: "unavailable", status: null };
    }
    if (backdrop || restored || error) {
      await painted();
      await bridge.desktopUpdate("ready");
    }
  }

  onMount(() => {
    void open();
    const timer = window.setInterval(() => {
      if (native?.phase === "running" || native?.phase === "late" ||
        (native?.phase === "failed" && !native.mac)) void action("status");
    }, 750);
    return () => window.clearInterval(timer);
  });
</script>

<svelte:window onkeydown={event => {
  if (event.key === "Escape" && !native && backdrop) void action("dismiss");
}} />

{#if backdrop}<img bind:this={picture} class="backdrop" src={backdrop} alt="" aria-hidden="true" />{/if}
<UpdateConfirm bind:this={confirmation} mac={native?.phase === "offer" && native.mac === "available"}
  checkWarning={native?.phase === "offer" ? native.warning : null}
  onconfirm={() => void action("confirm")} oncancel={() => void action("dismiss")} />
<UpdateCover boot={restored} view={cover} {error} onretry={() => void action("retry")} oncontinue={() => void action("dismiss")} />

<style>
  .backdrop { position: fixed; inset: 0; width: 100vw; height: 100dvh; object-fit: cover; pointer-events: none; user-select: none; }
</style>
