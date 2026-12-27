import { INSTALLED_NAMES } from '../../installation/names.ts';

export const LINUX_EXECUTOR_SERVICE_NAME = INSTALLED_NAMES.linux_joined_machine_service.newest;
export const LINUX_EXECUTOR_ENTRYPOINT = 'server/executor/mac/entrypoint.ts';
export const LINUX_EXECUTOR_DIRECTORY = INSTALLED_NAMES.linux_joined_machine_folder.newest;
export const JOIN_LEASE_TIMEOUT_SECONDS = 45;
export const JOIN_LEASE_POLL_SECONDS = 0.5;
export const JOIN_HEALTH_TIMEOUT_SECONDS = 3;
