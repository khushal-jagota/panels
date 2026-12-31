import type { AppScheme } from '../shared/appAddress.ts';

/** The connector keeps its database and passing files here. */
export const CONNECTIONS_DIRECTORY = 'connections';
/** The database that the connector makes in it. It holds each login, encrypted. */
export const CONNECTIONS_DATABASE_FILE = CONNECTIONS_DIRECTORY + '/connect.sqlite';
/** The part of the home's address that the connector owns. A service sends the person back here. */
export const CONNECTOR_MOUNT_PATH = '/connections';
export const SIGN_IN_RETURN_PATH = '/connections/oauth/callback';
/** Says only that the sign-in page is done. The app then asks the home for the result. */
export const iphone_return_address = (scheme: AppScheme): string =>
  `${scheme}://connections/sign-in-returned`;
export const CONNECT_ATTEMPT_SECONDS = 10 * 60;
export const CONNECTOR_CALL_MILLISECONDS = 120_000;
/** The card shows the whole request, so a larger one cannot be asked about. */
export const MAXIMUM_ASKED_INPUT_BYTES = 1024 * 1024;
/** A longer result stays on the home, and the agent reads it with a command. */
export const MAXIMUM_PROMPT_RESULT_CHARACTERS = 20_000;

/** Machine code carries an answer of 1 MiB at most, with its frame. A larger result becomes a file. */
export const MAXIMUM_ANSWER_BYTES = 768 * 1024;
/** The connector refuses a larger file, and removes each file after this time. */
export const MAXIMUM_FILE_BYTES = 100 * 1024 * 1024;
export const FILE_SECONDS = 24 * 60 * 60;
/** The connector ends a call first, so the caller gets its words and not a broken link. */
export const SERVICE_CALL_SECONDS = CONNECTOR_CALL_MILLISECONDS / 1000 + 60;

export const CHECK_INTERVAL_SECONDS = 24 * 60 * 60;

/** Below `/api`. A machine sends it in order with the other writes of the agent. */
export const CONNECTION_WAITS_PATH = '/connections/waits';
/** Between a machine and its home. */
export const CONNECTIONS_COPY_PATH = '/api/executor/connections';
/** Each added service brings up to 512 KB of tools. */
export const MAXIMUM_COPY_BYTES = 64 * 1024 * 1024;
export const DONE_ALONE_PATH = '/api/executor/connections/done';
