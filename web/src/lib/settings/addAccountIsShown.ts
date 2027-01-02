import type { DriverPresentation } from "../drivers/contracts";

export function addAccountIsShown(driver: DriverPresentation | null): boolean {
  return driver?.several_accounts === true;
}
