import { createSubscriber } from "svelte/reactivity";
import { FIRST_DATE_SETTINGS, momentIn, type DateSettings } from "../../../../server/shared/dates.ts";
import { createQuery } from "../createQuery";
import { mutateJson } from "../mutate";
import { queries } from "../queryCatalogue";
import { deviceZone } from "./deviceZone";

/** Also when the window gets the focus, because a device sleeps and moves. */
const eachMinute = createSubscriber((update) => {
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => { timer = setTimeout(() => { update(); wait(); }, 60_000 - Date.now() % 60_000); };
  wait();
  window.addEventListener("focus", update);
  return () => { clearTimeout(timer); window.removeEventListener("focus", update); };
});

/** The date settings of this person and the time now in their zone. Call it while a component starts. */
export function createDateSettings() {
  const query = createQuery(() => queries.dateSettings());
  const chosen = $derived(query.data ?? FIRST_DATE_SETTINGS);
  const zone = () => { eachMinute(); return chosen.time_zone ?? deviceZone(); };
  return {
    get chosen(): DateSettings { return chosen; },
    /** The zone that counts here: the chosen one, or else the zone of this device. */
    get zone() { return zone(); },
    get now() { return momentIn(zone()); },
  };
}

export const saveDateSettings = (change: Partial<DateSettings>): Promise<DateSettings> =>
  mutateJson<DateSettings>("/api/date-settings", { method: "PATCH", body: change });
