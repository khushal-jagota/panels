import { UNIT_TIMEOUT_STOP_SECONDS } from '../lifecycle/configuration.ts';
import {
  INSTALLER_LAUNCH_TIMEOUT_SECONDS,
  INSTALLER_START_SECONDS,
} from '../environments/updates/configuration.ts';
import { INSTALLED_NAMES } from './names.ts';

export const HOME_HEALTH_TIMEOUT_SECONDS = 60;
/** A moved home opens a full database. The pause limit of the move can end the wait earlier. */
export const MOVED_HOME_HEALTH_TIMEOUT_SECONDS = 300;
export const HOME_SERVICE_COMMAND_TIMEOUT_SECONDS = 30;
export const HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS = 10;
/** A stop command waits for the whole stop limit of the service, and then for its end. */
export const HOME_SERVICE_STOP_TIMEOUT_SECONDS = UNIT_TIMEOUT_STOP_SECONDS + 20;
/** The home and its machine code stop one after the other, and then their files leave. */
export const HOME_CLEANUP_TIMEOUT_SECONDS = 2 * HOME_SERVICE_STOP_TIMEOUT_SECONDS + 20;
export const HOME_COMMAND = INSTALLED_NAMES.command.newest;
/** The update credential, relative to the installation root, inside the server's private secrets folder. */
export const HOME_UPDATE_TOKEN_FILE = 'data/secrets/update-token';
/** What the service of a home's own machine starts, inside its runtime. */
export const HOME_MACHINE_ENTRYPOINT = 'server/installation/machine_main.ts';
/** A person waits for a home that can open a large database or repair a stopped update first. */
export const HOME_ANSWER_TIMEOUT_SECONDS = 300;
export const HOME_LOCK_WAIT_SECONDS = 5;
/** Between the end of the preparation of an update and the lock of its installer. */
export const UPDATE_START_SECONDS = INSTALLER_LAUNCH_TIMEOUT_SECONDS + INSTALLER_START_SECONDS;
/** After its machine code stopped, an agent that hangs in the system gets this long. */
export const AGENT_STOP_TIMEOUT_SECONDS = 60;
/** Tailscale answers from its own service on this computer. */
export const TAILSCALE_COMMAND_SECONDS = 20;
