<script lang="ts">
  import type { DriverIconPresentation } from "../../lib/drivers/contracts";
  let { icon }: { icon: DriverIconPresentation } = $props();
</script>

<span><img src={icon.url} alt="" /></span>

<style>
  span { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: #111; overflow: hidden; }
  img { width: 17px; height: 17px; }
</style>
