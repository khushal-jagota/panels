/** What the one setup sheet opens for. */
export type CloudSetupRequest = {
  /** The agent of the last step. */
  agent: string;
  /** The task that waits for the setup. */
  waiting?: string | null;
  /** Signs only this account in again. */
  again?: string;
  /** Runs once, after the last step. */
  ready?: () => void;
};
export const CLOUD_SETUP_EVENT = "regular-staff:cloud-setup";
/** Opens the one setup sheet, from any screen. */
export function setUpCloud(request: CloudSetupRequest): void {
  window.dispatchEvent(new CustomEvent<CloudSetupRequest>(CLOUD_SETUP_EVENT, { detail: request }));
}
