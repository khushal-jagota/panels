import type { DriverPresentation } from "./contracts";

export type BackendMarkPresentation =
  | Readonly<{ kind: "icon"; url: string; picture: boolean }>
  | Readonly<{ kind: "initials"; text: string }>
  | Readonly<{ kind: "pending" }>;

export function driverFor(
  key: string,
  drivers: readonly DriverPresentation[] | undefined
): DriverPresentation | null {
  return drivers?.find((driver) => driver.driver_kind === key) ?? null;
}

export function nonWorkerBackends<T extends { backend_key: string }>(
  cards: readonly T[], drivers: readonly DriverPresentation[] | undefined
): T[] {
  return drivers ? cards.filter(card => !driverFor(card.backend_key, drivers)?.worker_only) : [];
}

export function backendLabel(key: string, drivers: readonly DriverPresentation[] | undefined): string {
  return driverFor(key, drivers)?.label ?? (key === "" ? "" : key[0].toUpperCase() + key.slice(1));
}

export function backendInitials(key: string): string {
  return key
    .split(/[-_]/)
    .filter((part) => part !== "")
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

export function backendMark(
  key: string,
  drivers: readonly DriverPresentation[] | undefined
): BackendMarkPresentation {
  if (drivers === undefined) return { kind: "pending" };
  const driver = driverFor(key, drivers);
  if (driver === null) return { kind: "initials", text: backendInitials(key) };
  return { kind: "icon", url: driver.icon.url, picture: !driver.icon.monochrome };
}
