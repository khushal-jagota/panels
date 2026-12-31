// One run of a program of a release, with its progress lines and its stop.
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { INSTALLER_ENTRY, output, type UnpackedRelease } from './package';

/** The first line of an installer after its last step. The lines from there on are for a terminal. */
const INSTALLED_LINE = /^(Installed Regular Staff at |Machine joined\.)/;
const LOGIN_SHELL_SECONDS = 10;
/** How the two installers of a release begin the line that says why they stopped. */
export const REFUSAL = /^(Home setup|Join) refused: /;

export class ReleaseRun {
  private installer: ChildProcess | null = null;

  /** A running installer gets SIGTERM and removes what it made before it exits. */
  stop(): void {
    this.installer?.kill('SIGTERM');
  }

  /** Run the release's installer with its request on stdin, and show each step it prints. */
  install(entry: string, request: Record<string, unknown>, { node, payload, work }: UnpackedRelease, environment: NodeJS.ProcessEnv, step: (line: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(node, [join(payload, entry)], { cwd: work, env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
      this.installer = child;
      let errors = '';
      let pending = '';
      let installed = false;
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines.map((text) => text.trim()).filter(Boolean)) {
          installed ||= INSTALLED_LINE.test(line);
          if (!installed) step(line);
        }
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-8192); });
      child.on('error', reject);
      child.on('close', (code, killed) => {
        this.installer = null;
        if (code === 0) return resolve();
        const lines = errors.split('\n').map((line) => line.trim()).filter(Boolean);
        const refusal = lines.filter((line) => REFUSAL.test(line)).at(-1);
        reject(new Error(refusal
          ?? `The installer stopped unexpectedly (${killed ?? `exit ${code}`})${lines[0] ? `: ${lines[0]}` : '.'}`));
      });
      // The installer does nothing before its request, so the folder names it in time.
      try {
        if (child.pid) writeFileSync(join(work, `${INSTALLER_ENTRY}${child.pid}`), '');
        child.stdin.end(JSON.stringify(request));
      } catch (error) {
        child.kill('SIGTERM');
        reject(error);
      }
    });
  }
}

/**
 * The environment the person's terminal has. An app opened from the Dock has launchd's short
 * PATH, so the installer would miss agent programs that a terminal install finds, such as an
 * npm global folder or CODEX_HOME set in the shell profile. The login shell supplies them.
 */
export async function installerEnvironment(signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
  let base: NodeJS.ProcessEnv = process.env;
  const shell = process.env.SHELL;
  if (shell?.startsWith('/')) {
    try {
      const listed = await output(shell, ['-l', '-i', '-c', '/usr/bin/env -0'], AbortSignal.any([signal, AbortSignal.timeout(LOGIN_SHELL_SECONDS * 1000)]));
      const entries = listed.split('\0').map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]);
      const found = Object.fromEntries(entries.filter(([name]) => name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)));
      if (found.PATH) base = found;
    } catch {
      signal.throwIfAborted();
    }
  }
  return Object.fromEntries(Object.entries(base).filter(([name]) =>
    !/^(PLAN|PANELS|REGULAR_STAFF)_/.test(name) && !name.startsWith('ELECTRON_') && !name.startsWith('DYLD_') && !name.startsWith('LD_')
    && name !== 'NODE_OPTIONS' && name !== 'NODE_PATH'));
}
