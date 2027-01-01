/** Pi loads this file in place of its own MCP extension. It leaves out the named servers. */
import { pathToFileURL } from 'node:url';
// @ts-expect-error Pi gives its own packages to an extension.
import { createMcpExtension, getAgentDir } from '@earendil-works/pi-coding-agent';
import { OLD_COPIES_ENVIRONMENT_NAME, type OldCopiesForPi } from './old_copies_environment.ts';

interface Session {
  readonly cwd: string;
  isProjectTrusted(): boolean;
}
interface Settings {
  readonly servers: readonly { readonly name: string; readonly config: object }[];
}
export default async function (pi: unknown): Promise<void> {
  const { settings_reader, names }: OldCopiesForPi = JSON.parse(
    process.env[OLD_COPIES_ENVIRONMENT_NAME]!,
  );
  let read: (place: { agentDir: string; cwd: string; projectTrusted: boolean }) => Settings;
  try {
    ({ loadMcpConfig: read } = await import(pathToFileURL(settings_reader).href));
    if (typeof read !== 'function') return;
  } catch {
    // Pi then uses its own extension, and the run starts.
    return;
  }
  createMcpExtension({
    loadConfig(session: Session): Settings {
      const settings = read({
        ...{ agentDir: getAgentDir(), cwd: session.cwd },
        projectTrusted: session.isProjectTrusted(),
      });
      const servers = settings.servers.map((server) =>
        names.includes(server.name)
          ? { ...server, config: { ...server.config, enabled: false } }
          : server,
      );
      return { ...settings, servers };
    },
  })(pi);
}
