import { pageOf } from "../pageReads";
import { parseWorkspaceAddress } from "../workspaceAddress";
import { read_address } from "../../../../server/shared/thing_address";

/** The page at an address, whichever way leads to it. Review is one page. */
export function pageAt(hash: string): string {
  if (/^#\/review(?:[/?]|$)/.test(hash)) return "review";
  const address = parseWorkspaceAddress(hash);
  if (address) return pageOf(address);
  const thing = read_address(hash);
  return thing ? `${thing.kind}:${thing.id}` : hash;
}

/** The page with what the address opens on it: a file, or an earlier conversation. */
export function viewAt(hash: string): string {
  const query = hash.indexOf("?");
  return pageAt(hash) + (query < 0 ? "" : hash.slice(query));
}

/** Every address of an open file says where the file is from. */
export const hasFile = (hash: string): boolean => /[?&]source=/.test(hash);
