import type { BackendProbeEnvironment } from './contracts.ts';
/** Waits for work that this caller does not own, so its cancellation ends only the wait. */
export async function cancellable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return work;
  signal.throwIfAborted();
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([work, stopped.promise]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
/** The full probe shares its caller's lifetime without changing adapter signatures. */
export function cancellable_environment(
  environment: BackendProbeEnvironment,
  signal?: AbortSignal,
): BackendProbeEnvironment {
  if (signal === undefined) return environment;
  return {
    site_updater: environment.site_updater?.bind(environment),
    install_bundled: environment.install_bundled?.bind(environment),
    npm_command: environment.npm_command?.bind(environment),
    broken_override: environment.broken_override?.bind(environment),
    executable_path: (name) => {
      signal.throwIfAborted();
      return environment.executable_path(name);
    },
    real_path: (path) => environment.real_path(path),
    modified_time_ms: (path) => environment.modified_time_ms?.(path) ?? null,
    user_local_npm_prefix: () => environment.user_local_npm_prefix(),
    prefix_is_owned_and_writable: (prefix) => environment.prefix_is_owned_and_writable(prefix),
    run: (argv, options) => environment.run(argv, { ...options, signal }),
    latest_released_version: (name, options) =>
      environment.latest_released_version(name, { ...options, signal }),
  };
}
