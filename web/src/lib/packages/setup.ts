import type { PackageScript } from "../../../../server/packages/contracts";
import type { Timing } from "../../../../server/schedules/contracts";
import type { WatchSummary } from "../../../../server/watches/contracts";

export const warning = "Another person wrote these programs. They run on your computer, and they can open your files and use the internet.";
export function when(schedule: PackageScript["schedule"]): string {
  if ("every_minutes" in schedule) return schedule.every_minutes === 1 ? "Every minute" : `Every ${schedule.every_minutes} minutes`;
  const days = "daily" in schedule ? "Daily" : "weekly" in schedule ? schedule.weekly.map(d => d[0].toUpperCase()+d.slice(1)).join(", ") : schedule.once;
  return days + " at " + schedule.times.join(", ");
}
export function localWhen(timing:Timing|null|undefined, seconds:number) {
  return when(timing ? { times: timing.times, ...timing.repeat } : { every_minutes: seconds/60 });
}
export function stateOf(info: WatchSummary["hired"]) {
  if (!info) return "";
  return {off:"", on:"On", waiting:"Waits for your "+info.missing?.toLowerCase(), testing:"Testing…", failed:"The test failed"}[info.state];
}

export function unsupported(source:import("../../../../server/packages/contracts").PackageText,script:PackageScript){
  if(script.omitted) return;
  for(const read of script.reads){
    const job=source.connections?.find(job=>job.name===read.connection);
    if(!job) return read.connection;
    const missing=job.services.find(id=>!read.services.includes(id));
    if(missing) return missing;
  }
}
