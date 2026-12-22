<script lang="ts">
  import ThreeStopSwitch from "./ThreeStopSwitch.svelte";
  import { railFocus, RAIL_FOCUS_CHOICES, setRailFocus } from "../lib/railFocus.svelte";
</script>

<ThreeStopSwitch setting={railFocus.setting} names={RAIL_FOCUS_CHOICES} label="Focus" shortcut="focus" select={setRailFocus} />
