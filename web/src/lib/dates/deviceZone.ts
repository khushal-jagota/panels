import { mutateJson } from "../mutate";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";

/** After this time without a press or a key, the person may have used another device. */
const AWAY_MS = 60_000;

/** The system can change it while the app is open. */
export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function tell(time_zone: string): Promise<void> {
  const { body } = await queryClient.fetchQuery(queries.dateSettings());
  if (body.device_time_zone !== time_zone)
    await mutateJson("/api/date-settings/device-time-zone", { method: "PUT", body: { time_zone } });
}

/** Tells the home the zone of this device when a person uses this window again. An open window that
 *  nobody uses stays silent, because the device that a person used last counts. */
export function tellDeviceZone(): () => void {
  let used = -Infinity;
  let told = "";
  const use = (event: Event) => {
    const now = Date.now();
    const zone = deviceZone();
    const again = event.type === "focus" || now - used > AWAY_MS || zone !== told;
    used = now;
    told = zone;
    if (again) void tell(zone).catch(() => undefined);
  };
  const events = ["focus", "pointerdown", "keydown"] as const;
  // Focus does not bubble, so without `capture` only the focus of the window itself arrives.
  for (const name of events) window.addEventListener(name, use, { capture: name !== "focus", passive: true });
  return () => { for (const name of events) window.removeEventListener(name, use, { capture: name !== "focus" }); };
}
