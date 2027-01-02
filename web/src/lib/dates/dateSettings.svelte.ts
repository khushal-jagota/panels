import { createSubscriber } from "svelte/reactivity";
import { FIRST_DATE_SETTINGS, momentIn, type DateSettings } from "../../../../server/shared/dates.ts";
import { createQuery } from "../createQuery";
import { mutateJson } from "../mutate";
import { queries } from "../queryCatalogue";

const eachMinute = createSubscriber((update) => {
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => { timer = setTimeout(() => { update(); wait(); }, 60_000 - Date.now() % 60_000); };
  wait();
  return () => clearTimeout(timer);
});

/** The date settings of this person and the time now in their zone. Call it while a component starts. */
export function createDateSettings() {
  const query = createQuery(() => queries.dateSettings());
  const chosen = $derived(query.data ?? FIRST_DATE_SETTINGS);
  const zone = $derived(chosen.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  return {
    /** `time_zone` is null until this person chose one. Then `now` follows the device. */
    get chosen() { return chosen; },
    get now() { eachMinute(); return momentIn(zone); },
  };
}

export const saveDateSettings = (change: Partial<DateSettings>): Promise<DateSettings> =>
  mutateJson<DateSettings>("/api/date-settings", { method: "PATCH", body: change });
