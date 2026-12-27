import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';

interface RunningProcess {
  readonly parent: number;
  readonly program: string;
  readonly arguments: readonly string[];
}
function linux_process(pid: number): RunningProcess | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [program = '', ...rest] = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    // The name of the program is in brackets and can hold spaces and brackets.
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    return { parent, program, arguments: rest };
  } catch {
    return undefined;
  }
}
function listed(columns: string): ReadonlyMap<number, string> {
  const { stdout } = spawnSync('ps', ['-axww', '-o', `pid=,${columns}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Map(
    (stdout ?? '').split('\n').flatMap((line) => {
      const [, pid, rest] = /^\s*(\d+)\s+(.*?)\s*$/.exec(line) ?? [];
      return pid ? [[Number(pid), rest!] as const] : [];
    }),
  );
}
/** `ps` joins the arguments with spaces, so only the path of the program tells where they begin. */
function listed_processes(): (pid: number) => RunningProcess | undefined {
  const programs = listed('ppid=,comm=');
  const commands = listed('args=');
  return (pid) => {
    const [, parent, program] = /^(\d+)\s+(.*)$/.exec(programs.get(pid) ?? '') ?? [];
    if (!program) return undefined;
    const command = commands.get(pid) ?? '';
    const rest = command.startsWith(program + ' ') ? command.slice(program.length) : '';
    return { parent: Number(parent), program, arguments: rest.trim().split(/\s+/) };
  };
}
/** A path names a program in its file or in a folder, for example `claude/versions/2.1.354`. */
function is_program(path: string, name: string): boolean {
  return path.split('/').some((part) => part.replace(/^\./, '').split('.')[0] === name);
}
/**
 * The program whose background service is between this command and the process that started its
 * agent, or null. A parent that nobody can read ends the search.
 */
export function shared_service_above(agent_starter: number): string | null {
  const read = process.platform === 'linux' ? linux_process : listed_processes();
  for (let pid = process.ppid; pid > 1 && pid !== agent_starter;) {
    const current = read(pid);
    if (!current) return null;
    const service = BUILT_IN_MANIFESTS.find(({ manifest }) => {
      const [first, ...others] = manifest.shared_service_arguments ?? [];
      return (
        first !== undefined &&
        current.arguments[0] === first &&
        others.every((value) => current.arguments.includes(value)) &&
        is_program(current.program, manifest.executable.name)
      );
    });
    if (service) return service.client.label;
    pid = current.parent;
  }
  return null;
}
