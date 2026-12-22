import { fetchJson } from "../api";
import type { DriversResponse } from "./contracts";

export function readDrivers(): Promise<DriversResponse> {
  return fetchJson<DriversResponse>("/api/drivers");
}
