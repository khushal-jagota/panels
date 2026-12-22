import { UNIT_TIMEOUT_STOP_SECONDS } from '../lifecycle/configuration.ts';

export const HOME_HEALTH_TIMEOUT_SECONDS = 60;
/** A moved home opens a full database. The pause limit of the move can end the wait earlier. */
export const MOVED_HOME_HEALTH_TIMEOUT_SECONDS = 300;
export const HOME_SERVICE_COMMAND_TIMEOUT_SECONDS = 30;
export const HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS = 10;
/** A stop command waits for the whole stop limit of the service, and then for its end. */
export const HOME_SERVICE_STOP_TIMEOUT_SECONDS = UNIT_TIMEOUT_STOP_SECONDS + 20;
/** The home and its machine code stop one after the other, and then their files leave. */
export const HOME_CLEANUP_TIMEOUT_SECONDS = 2 * HOME_SERVICE_STOP_TIMEOUT_SECONDS + 20;
/** The account's `panels` command, relative to the account home. */
export const HOME_COMMAND = '.local/bin/panels';
/** The update credential, relative to the installation root, inside the server's private secrets folder. */
export const HOME_UPDATE_TOKEN_FILE = 'data/secrets/update-token';
/** What the service of a home's own machine starts, inside its runtime. */
export const HOME_MACHINE_ENTRYPOINT = 'server/installation/machine_main.ts';
