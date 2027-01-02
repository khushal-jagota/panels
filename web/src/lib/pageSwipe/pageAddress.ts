import { isCalendarAddress } from "../../components/calendar/address";
import { pageOf } from "../pageReads";
import { parseWorkspaceAddress } from "../workspaceAddress";

/** The page at an address, whichever way leads to it. Review and the calendar are each one page. */
export function pageAt(hash: string): string {
  if (/^#\/review(?:[/?]|$)/.test(hash)) return "review";
  if (isCalendarAddress(hash)) return "calendar";
  const address = parseWorkspaceAddress(hash);
  return address ? pageOf(address) : hash;
}

/** The page with what the address opens on it: a file, or an earlier conversation. */
export function viewAt(hash: string): string {
  const query = hash.indexOf("?");
  return pageAt(hash) + (query < 0 ? "" : hash.slice(query));
}

/** Every address of an open file says where the file is from. */
export const hasFile = (hash: string): boolean => /[?&]source=/.test(hash);
