<script lang="ts">
  import { momentIn, sayTime } from "../../../../server/shared/dates.ts";
  import type { FieldType, Meaning } from "../../../../server/shared/notebook.ts";
  import { createDateSettings } from "../dates/dateSettings.svelte";
  import { sayDay } from "./sayValue";

  let { type, means }: { type: FieldType; means: Extract<Meaning, { is: "day" | "moment" }> } = $props();

  const settings = createDateSettings();
  const at = $derived(means.is === "day" ? { day: means.day, time: null } : momentIn(settings.zone, new Date(means.at)));
</script>

{sayDay(type, at.day, settings.now.day)}{at.time ? `, ${sayTime(at.time, settings.chosen.hours)}` : ""}
